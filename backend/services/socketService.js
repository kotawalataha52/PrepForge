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

const MAX_HISTORY_MESSAGES = 12;
const MAX_COVERED_TOPICS = 30;
const MAX_MESSAGE_LENGTH = 4000;
const WARN_STRIKE_THRESHOLD = 2;
const TERMINATE_STRIKE_THRESHOLD = 4;

/**
 * Build a de-duplicated, oldest-first bounded list (max 30 lines) of topics/questions
 * already asked by the interviewer, without making an extra LLM call.
 */
function buildCoveredTopicsList(transcript, existingSummary = '') {
  const seen = new Set();
  const topics = [];

  const addLine = (raw) => {
    const clean = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    if (clean.startsWith('[CONDUCT WARNING') || clean.startsWith('[INTERVIEW TERMINATED')) {
      return;
    }
    const line = clean.slice(0, 100);
    if (!seen.has(line)) {
      seen.add(line);
      topics.push(line);
    }
  };

  if (existingSummary) {
    for (const line of String(existingSummary).split('\n')) {
      if (topics.length >= MAX_COVERED_TOPICS) break;
      addLine(line);
    }
  }

  if (Array.isArray(transcript)) {
    for (const turn of transcript) {
      if (topics.length >= MAX_COVERED_TOPICS) break;
      if (turn.sender === 'bot') {
        addLine(turn.text);
      }
    }
  }

  return topics.slice(0, MAX_COVERED_TOPICS).join('\n');
}

const initSocket = (server, options = {}) => {
  const throttleMs = options.throttleMs ?? 1000;
  const maxUserTurns = options.maxUserTurns ?? 40;
  const maxUserMessages = options.maxUserMessages ?? 30;
  const userWindowMs = options.userWindowMs ?? 5 * 60 * 1000;

  // Per-session in-flight lock and per-user rolling rate-limit window
  const inFlightSessions = new Set();
  const userMessageTimestamps = new Map();

  function checkAndRecordUserLimit(userId) {
    const now = Date.now();
    const cutoff = now - userWindowMs;
    const existing = userMessageTimestamps.get(userId) || [];
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length >= maxUserMessages) {
      userMessageTimestamps.set(userId, recent);
      return false;
    }
    recent.push(now);
    userMessageTimestamps.set(userId, recent);
    return true;
  }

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

      // Per-session in-flight lock prevents concurrent processing races
      if (inFlightSessions.has(roomId)) {
        const msg = 'Please wait for the interviewer to respond.';
        socket.emit('bot_error', { message: msg, retryable: true });
        ack?.({ ok: false, error: msg });
        return;
      }

      inFlightSessions.add(roomId);

      try {
        // Per-socket throttle (~1 message per second)
        const now = Date.now();
        if (throttleMs > 0 && socket.data.lastMessageAt && now - socket.data.lastMessageAt < throttleMs) {
          const msg = 'You are sending messages too quickly. Please wait a second before retrying.';
          socket.emit('bot_error', { message: msg, retryable: true });
          ack?.({ ok: false, error: msg });
          return;
        }
        socket.data.lastMessageAt = now;

        const userId = socket.user._id.toString();
        const session = await InterviewSession.findById(roomId);
        if (!session || session.user.toString() !== userId) {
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

        const priorTranscript = session.transcript || [];
        const userTurnCount = priorTranscript.filter((m) => m.sender === 'user').length;
        if (userTurnCount >= maxUserTurns) {
          const msg = `Maximum turn limit (${maxUserTurns}) reached. Please finish the interview to view your results.`;
          socket.emit('bot_error', { message: msg, retryable: false });
          ack?.({ ok: false, error: msg });
          return;
        }

        // Per-user rolling rate limit across all sockets
        if (!checkAndRecordUserLimit(userId)) {
          const msg = 'Rate limit exceeded for live interview messages. Please wait a few minutes before sending more.';
          socket.emit('bot_error', { message: msg, retryable: true });
          ack?.({ ok: false, error: msg });
          return;
        }

        io.to(roomId).emit('bot_typing', { isTyping: true });

        const userPrompt = isCode
          ? `[CODE_SUBMISSION: ${language || 'Code'}]\n${message}`
          : message.trim();

        const isCodeMessage = Boolean(isCode) || message.startsWith('[CODE_SUBMISSION');
        const lastBotMessage = [...priorTranscript].reverse().find((m) => m.sender === 'bot');
        const recentHistory = priorTranscript.slice(-MAX_HISTORY_MESSAGES);
        const topicsCovered = buildCoveredTopicsList(priorTranscript, session.summary);
        const isFirstMessage = priorTranscript.length === 0;
        const turnCount = userTurnCount + 1;

        let classification = { onTopic: true };
        let generatedReply = '';

        if (isCodeMessage) {
          generatedReply = await getInterviewBotResponse(
            userPrompt,
            session.resumeContext,
            isFirstMessage,
            turnCount,
            recentHistory,
            topicsCovered
          );
        } else {
          const [classRes, replyRes] = await Promise.all([
            classifyCandidateMessage(message.trim(), lastBotMessage?.text || '', session.role),
            getInterviewBotResponse(
              userPrompt,
              session.resumeContext,
              isFirstMessage,
              turnCount,
              recentHistory,
              topicsCovered
            )
          ]);
          classification = classRes;
          generatedReply = replyRes;
        }

        const isOffTopic = classification && classification.onTopic === false;
        const offTopicReason = classification?.reason || 'Off-topic response';
        const nextStrikes = isOffTopic ? (session.strikes || 0) + 1 : 0;

        // Terminate only after 4 consecutive clear off-topic turns
        if (nextStrikes >= TERMINATE_STRIKE_THRESHOLD) {
          const terminationMsg =
            `[INTERVIEW TERMINATED]: This interview has been terminated after ${TERMINATE_STRIKE_THRESHOLD} consecutive off-topic turns. Your final score is 0/100.`;

          await InterviewSession.findOneAndUpdate(
            { _id: roomId, status: 'active' },
            {
              $push: {
                transcript: {
                  $each: [
                    { sender: 'user', text: userPrompt, isCode: isCodeMessage, language },
                    { sender: 'bot', text: terminationMsg }
                  ]
                }
              },
              $set: {
                strikes: nextStrikes,
                status: 'terminated',
                summary: topicsCovered
              }
            },
            { returnDocument: 'after' }
          );

          io.to(roomId).emit('bot_typing', { isTyping: false });
          io.to(roomId).emit('new_message', {
            sender: 'bot',
            text: terminationMsg,
            isTermination: true,
            strikes: nextStrikes
          });
          io.to(roomId).emit('interview_terminated', {
            reason: offTopicReason || `Candidate reached ${TERMINATE_STRIKE_THRESHOLD} consecutive off-topic turns.`,
            score: 0,
            finalMessage: terminationMsg,
            strikes: nextStrikes
          });
          ack?.({ ok: true, terminated: true });
          return;
        }

        let botResponse = generatedReply;
        if (isOffTopic && nextStrikes >= WARN_STRIKE_THRESHOLD) {
          const remaining = TERMINATE_STRIKE_THRESHOLD - nextStrikes;
          botResponse =
            `[CONDUCT WARNING (${nextStrikes}/${TERMINATE_STRIKE_THRESHOLD})]: Please keep your responses focused on the technical interview (${offTopicReason}). ` +
            `${remaining} more consecutive off-topic ${remaining === 1 ? 'turn' : 'turns'} will automatically end the session. Let's return to the technical problem—how would you approach it?`;

          io.to(roomId).emit('conduct_warning', {
            strikes: nextStrikes,
            maxStrikes: TERMINATE_STRIKE_THRESHOLD,
            reason: offTopicReason
          });
        }

        const updatedTopics = buildCoveredTopicsList(
          [...priorTranscript, { sender: 'bot', text: botResponse }],
          topicsCovered
        );

        await InterviewSession.findOneAndUpdate(
          { _id: roomId, status: 'active' },
          {
            $push: {
              transcript: {
                $each: [
                  { sender: 'user', text: userPrompt, isCode: isCodeMessage, language },
                  { sender: 'bot', text: botResponse }
                ]
              }
            },
            $set: {
              strikes: nextStrikes,
              summary: updatedTopics
            }
          },
          { returnDocument: 'after' }
        );

        io.to(roomId).emit('bot_typing', { isTyping: false });
        io.to(roomId).emit('new_message', {
          sender: 'bot',
          text: botResponse,
          isCodeReview: isCodeMessage,
          strikes: nextStrikes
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
      } finally {
        inFlightSessions.delete(roomId);
      }
    });
  });

  return io;
};

module.exports = {
  initSocket,
  buildCoveredTopicsList,
  MAX_HISTORY_MESSAGES,
  MAX_COVERED_TOPICS
};
