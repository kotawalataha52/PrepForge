const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const InterviewSession = require('../models/InterviewSession');
const { getJwtSecret, getAllowedOrigins } = require('../config/env');
const {
  getInterviewBotResponse,
  classifyCandidateMessage
} = require('./geminiService');

const MAX_HISTORY_TURNS = 12;
const MAX_MESSAGE_LENGTH = 4000;
const WARN_STRIKE_THRESHOLD = 2;
const TERMINATE_STRIKE_THRESHOLD = 4;

function buildRunningSummary(overflowTurns) {
  if (!Array.isArray(overflowTurns) || overflowTurns.length === 0) {
    return '';
  }
  const lines = overflowTurns.map((turn) => {
    const speaker = turn.sender === 'bot' ? 'Q' : 'A';
    const snippet = String(turn.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    return `${speaker}: ${snippet}`;
  });
  const joined = lines.join(' | ');
  return joined.length > 1000 ? joined.slice(joined.length - 1000) : joined;
}

const initSocket = (server, options = {}) => {
  const throttleMs = options.throttleMs ?? 1000;

  const io = new Server(server, {
    cors: {
      origin: getAllowedOrigins(),
      methods: ['GET', 'POST'],
      credentials: true
    }
  });

  // Authenticate every socket connection via JWT in handshake.auth.token
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake?.auth?.token;
      if (!token || typeof token !== 'string') {
        return next(new Error('Authentication error: Token required'));
      }

      const decoded = jwt.verify(token, getJwtSecret());
      const user = await User.findById(decoded.id);
      if (!user) {
        return next(new Error('Authentication error: User not found'));
      }

      socket.user = user;
      return next();
    } catch {
      return next(new Error('Authentication error: Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    socket.on('join_interview', async (payload, ack) => {
      try {
        const interviewId = String(payload?.interviewId || payload?.id || '');
        if (!mongoose.Types.ObjectId.isValid(interviewId)) {
          const msg = 'Invalid interview session ID.';
          socket.emit('interview_error', { message: msg });
          ack?.({ ok: false, error: msg });
          return;
        }

        const session = await InterviewSession.findById(interviewId);
        if (!session) {
          const msg = 'Interview session not found.';
          socket.emit('interview_error', { message: msg });
          ack?.({ ok: false, error: msg });
          return;
        }

        if (session.user.toString() !== socket.user._id.toString()) {
          const msg = 'Not authorized to join this interview session.';
          socket.emit('interview_error', { message: msg });
          ack?.({ ok: false, error: msg });
          return;
        }

        await socket.join(interviewId);
        socket.emit('interview_joined', {
          interviewId,
          role: session.role,
          status: session.status,
          strikes: session.strikes,
          transcript: session.transcript
        });
        ack?.({ ok: true, interviewId });
      } catch (err) {
        console.error('join_interview error:', err);
        socket.emit('interview_error', { message: 'Failed to join interview session.' });
        ack?.({ ok: false, error: 'Failed to join interview session.' });
      }
    });

    socket.on('chat_message', async (data, ack) => {
      const { interviewId, message, isCode, language } = data || {};
      const roomId = typeof interviewId === 'string' ? interviewId : String(interviewId || '');

      // Verify sender is in this interview room
      if (!roomId || !socket.rooms.has(roomId)) {
        const msg = 'You must join this interview session before sending messages.';
        socket.emit('bot_error', { message: msg, retryable: false });
        ack?.({ ok: false, error: msg });
        return;
      }

      // Validate message type and length
      if (typeof message !== 'string' || !message.trim() || message.length > MAX_MESSAGE_LENGTH) {
        const msg = `Message must be a non-empty string of at most ${MAX_MESSAGE_LENGTH} characters.`;
        socket.emit('bot_error', { message: msg, retryable: false });
        ack?.({ ok: false, error: msg });
        return;
      }

      // Per-socket throttle (~1 message per second)
      const now = Date.now();
      if (throttleMs > 0 && socket.data.lastMessageAt && now - socket.data.lastMessageAt < throttleMs) {
        const msg = 'You are sending messages too quickly. Please wait a second before retrying.';
        socket.emit('bot_error', { message: msg, retryable: true });
        ack?.({ ok: false, error: msg });
        return;
      }
      socket.data.lastMessageAt = now;

      try {
        const session = await InterviewSession.findById(roomId);
        if (!session || session.user.toString() !== socket.user._id.toString()) {
          const msg = 'Not authorized for this interview session.';
          socket.emit('bot_error', { message: msg, retryable: false });
          ack?.({ ok: false, error: msg });
          return;
        }

        if (session.status !== 'active') {
          const msg = 'This interview session is no longer active.';
          socket.emit('bot_error', { message: msg, retryable: false });
          ack?.({ ok: false, error: msg });
          return;
        }

        io.to(roomId).emit('bot_typing', { isTyping: true });

        const userPrompt = isCode
          ? `[CODE_SUBMISSION: ${language || 'Code'}]\n${message}`
          : message.trim();

        const isCodeMessage = Boolean(isCode) || message.startsWith('[CODE_SUBMISSION');
        const lastBotMessage = [...session.transcript].reverse().find((m) => m.sender === 'bot');

        // Run fair Gemini conduct classifier ONLY on non-code messages
        let isOffTopic = false;
        let offTopicReason = '';
        if (!isCodeMessage) {
          const classification = await classifyCandidateMessage(
            message.trim(),
            lastBotMessage?.text || '',
            session.role
          );
          if (classification && classification.onTopic === false) {
            isOffTopic = true;
            offTopicReason = classification.reason || 'Off-topic response';
            session.strikes = (session.strikes || 0) + 1;
          } else {
            session.strikes = 0;
          }
        } else {
          session.strikes = 0;
        }

        // Terminate only after 4 consecutive clear off-topic turns
        if (session.strikes >= TERMINATE_STRIKE_THRESHOLD) {
          const terminationMsg =
            `[INTERVIEW TERMINATED]: This interview has been terminated after ${TERMINATE_STRIKE_THRESHOLD} consecutive off-topic turns. Your final score is 0/100.`;

          session.status = 'terminated';
          session.transcript.push({ sender: 'user', text: userPrompt, isCode: isCodeMessage, language });
          session.transcript.push({ sender: 'bot', text: terminationMsg });
          await session.save();

          io.to(roomId).emit('bot_typing', { isTyping: false });
          io.to(roomId).emit('new_message', {
            sender: 'bot',
            text: terminationMsg,
            isTermination: true,
            strikes: session.strikes
          });
          io.to(roomId).emit('interview_terminated', {
            reason: offTopicReason || `Candidate reached ${TERMINATE_STRIKE_THRESHOLD} consecutive off-topic turns.`,
            score: 0,
            finalMessage: terminationMsg,
            strikes: session.strikes
          });
          ack?.({ ok: true, terminated: true });
          return;
        }

        let botResponse = '';

        // Warn at 2+ consecutive off-topic turns (and continue without terminating until 4)
        if (isOffTopic && session.strikes >= WARN_STRIKE_THRESHOLD) {
          const remaining = TERMINATE_STRIKE_THRESHOLD - session.strikes;
          botResponse =
            `[CONDUCT WARNING (${session.strikes}/${TERMINATE_STRIKE_THRESHOLD})]: Please keep your responses focused on the technical interview (${offTopicReason}). ` +
            `${remaining} more consecutive off-topic ${remaining === 1 ? 'turn' : 'turns'} will automatically end the session. Let's return to the technical problem—how would you approach it?`;

          io.to(roomId).emit('conduct_warning', {
            strikes: session.strikes,
            maxStrikes: TERMINATE_STRIKE_THRESHOLD,
            reason: offTopicReason
          });
        } else {
          const priorTranscript = session.transcript || [];
          const overflowCount = Math.max(0, priorTranscript.length - MAX_HISTORY_TURNS);
          const recentHistory = priorTranscript.slice(-MAX_HISTORY_TURNS);
          const runningSummary = overflowCount > 0
            ? buildRunningSummary(priorTranscript.slice(0, overflowCount))
            : session.summary;

          const turnCount = priorTranscript.filter((m) => m.sender === 'user').length + 1;
          const isFirstMessage = priorTranscript.length === 0;

          botResponse = await getInterviewBotResponse(
            userPrompt,
            session.resumeContext,
            isFirstMessage,
            turnCount,
            recentHistory,
            runningSummary
          );
        }

        session.transcript.push({ sender: 'user', text: userPrompt, isCode: isCodeMessage, language });
        session.transcript.push({ sender: 'bot', text: botResponse });

        if (session.transcript.length > MAX_HISTORY_TURNS) {
          session.summary = buildRunningSummary(session.transcript.slice(0, -MAX_HISTORY_TURNS));
        }

        await session.save();

        io.to(roomId).emit('bot_typing', { isTyping: false });
        io.to(roomId).emit('new_message', {
          sender: 'bot',
          text: botResponse,
          isCodeReview: isCodeMessage,
          strikes: session.strikes
        });
        ack?.({ ok: true });
      } catch (error) {
        console.error('Bot Error:', error);
        io.to(roomId).emit('bot_typing', { isTyping: false });
        socket.emit('bot_error', {
          message: 'The AI interviewer is temporarily unavailable. Please retry your message.',
          retryable: true
        });
        ack?.({ ok: false, error: 'AI unavailable' });
      }
    });
  });

  return io;
};

module.exports = { initSocket };
