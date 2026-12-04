const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const { io: Client } = require('socket.io-client');
const { connectTestDb, clearTestDb, closeTestDb } = require('./helpers/testSetup');
const { createApp } = require('../app');
const { initSocket } = require('../services/socketService');
const User = require('../models/User');
const InterviewSession = require('../models/InterviewSession');

describe('Phase 3 - Socket Auth, Room Ownership, Validation & Throttling', () => {
  let server;
  let ioServer;
  let port;
  let originalFetch;
  const openClients = [];

  before(async () => {
    await connectTestDb();
    const app = createApp();
    server = http.createServer(app);
    ioServer = initSocket(server, { throttleMs: 1000 });
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        port = server.address().port;
        resolve();
      });
    });
  });

  beforeEach(async () => {
    await clearTestDb();
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    while (openClients.length > 0) {
      const c = openClients.pop();
      try {
        c.disconnect();
      } catch {
        // ignore cleanup error
      }
    }
  });

  after(async () => {
    if (ioServer) {
      await new Promise((resolve) => ioServer.close(() => resolve()));
    }
    if (server && server.listening) {
      await new Promise((resolve) => server.close(() => resolve()));
    }
    await closeTestDb();
  });

  function connectClient(token) {
    const client = Client(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      autoConnect: true,
      reconnection: false,
      auth: token ? { token } : {}
    });
    openClients.push(client);
    return client;
  }

  async function createUserAndToken(name, email) {
    const user = await User.create({ name, email, password: 'Password123!' });
    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    return { user, token };
  }

  it('rejects socket connection without a token', async () => {
    const client = connectClient(null);

    const err = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Expected connect_error')), 3000);
      client.on('connect', () => {
        clearTimeout(timer);
        reject(new Error('Should not have connected without token'));
      });
      client.on('connect_error', (e) => {
        clearTimeout(timer);
        resolve(e);
      });
    });

    assert.match(err.message, /Authentication error/i);
  });

  it('prevents User B from joining User A interview session', async () => {
    const { user: userA } = await createUserAndToken('User A', 'usera@example.com');
    const { token: tokenB } = await createUserAndToken('User B', 'userb@example.com');

    const session = await InterviewSession.create({
      user: userA._id,
      role: 'Backend Engineer',
      resumeContext: 'Secret resume context for User A'
    });

    const clientB = connectClient(tokenB);
    await new Promise((resolve) => clientB.on('connect', resolve));

    const ack = await new Promise((resolve) => {
      clientB.emit('join_interview', { interviewId: session._id.toString() }, resolve);
    });

    assert.equal(ack.ok, false);
    assert.match(ack.error, /Not authorized/i);
  });

  it('rejects oversize messages (> 4000 chars) and throttles rapid consecutive messages', async () => {
    const { user, token } = await createUserAndToken('User A', 'userc@example.com');
    const session = await InterviewSession.create({
      user: user._id,
      role: 'Backend Engineer',
      resumeContext: 'Node.js resume'
    });

    const client = connectClient(token);
    await new Promise((resolve) => client.on('connect', resolve));

    const joinAck = await new Promise((resolve) => {
      client.emit('join_interview', { interviewId: session._id.toString() }, resolve);
    });
    assert.equal(joinAck.ok, true);

    const oversizeAck = await new Promise((resolve) => {
      client.emit('chat_message', {
        interviewId: session._id.toString(),
        message: 'x'.repeat(4001)
      }, resolve);
    });
    assert.equal(oversizeAck.ok, false);
    assert.match(oversizeAck.error, /4000/);

    // Mock Gemini for a valid first message and immediately send a second message to test throttle
    globalThis.fetch = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const isClassifier = Boolean(body.generationConfig?.responseSchema);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: isClassifier
                  ? JSON.stringify({ onTopic: true, reason: 'Technical response' })
                  : 'Great! Can you explain the time complexity?'
              }]
            }
          }]
        })
      };
    };

    const firstAck = await new Promise((resolve) => {
      client.emit('chat_message', {
        interviewId: session._id.toString(),
        message: 'I used a hash map for O(1) lookups.'
      }, resolve);
    });
    assert.equal(firstAck.ok, true);

    const throttledAck = await new Promise((resolve) => {
      client.emit('chat_message', {
        interviewId: session._id.toString(),
        message: 'And another message immediately.'
      }, resolve);
    });
    assert.equal(throttledAck.ok, false);
    assert.match(throttledAck.error, /too quickly/i);
  });

  it('completes a valid authenticated flow, persists transcript, and caps history sent to Gemini at 12 turns + summary', async () => {
    const { user, token } = await createUserAndToken('User D', 'userd@example.com');

    // Pre-populate 16 turns (> 12) so we can verify the 12-turn cap + running summary
    const priorTurns = [];
    for (let i = 1; i <= 16; i++) {
      priorTurns.push({
        sender: i % 2 === 1 ? 'user' : 'bot',
        text: `Turn ${i} technical discussion content`
      });
    }

    const session = await InterviewSession.create({
      user: user._id,
      role: 'Full Stack Engineer',
      resumeContext: 'React + Node.js architecture',
      transcript: priorTurns
    });

    let capturedBotPrompt = '';
    globalThis.fetch = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const isClassifier = Boolean(body.generationConfig?.responseSchema);
      if (!isClassifier) {
        capturedBotPrompt = body.contents[0].parts[0].text;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: isClassifier
                  ? JSON.stringify({ onTopic: true, reason: 'On topic' })
                  : 'Let us analyze how you would scale WebSockets horizontally.'
              }]
            }
          }]
        })
      };
    };

    const client = connectClient(token);
    await new Promise((resolve) => client.on('connect', resolve));

    const joinAck = await new Promise((resolve) => {
      client.emit('join_interview', {
        interviewId: session._id.toString(),
        context: 'IGNORED_CLIENT_CONTEXT'
      }, resolve);
    });
    assert.equal(joinAck.ok, true);

    const botReplyPromise = new Promise((resolve) => {
      client.once('new_message', resolve);
    });

    const msgAck = await new Promise((resolve) => {
      client.emit('chat_message', {
        interviewId: session._id.toString(),
        message: 'I would use Redis pub/sub adapter for Socket.io.'
      }, resolve);
    });

    assert.equal(msgAck.ok, true);
    const botReply = await botReplyPromise;
    assert.equal(botReply.sender, 'bot');
    assert.match(botReply.text, /scale WebSockets/);

    // Verify 12-message history cap + TOPICS ALREADY COVERED in prompt sent to Gemini
    assert.match(capturedBotPrompt, /TOPICS ALREADY COVERED/);
    const historyBlock = capturedBotPrompt.split('<UNTRUSTED_HISTORY>')[1].split('</UNTRUSTED_HISTORY>')[0];
    assert.equal(historyBlock.includes('Turn 4 technical discussion content'), false);
    assert.equal(historyBlock.includes('Turn 5 technical discussion content'), true);
    assert.equal(historyBlock.includes('Turn 16 technical discussion content'), true);
    const historyMatches = historyBlock.match(/Turn \d+ technical discussion content/g) || [];
    assert.equal(historyMatches.length, 12);

    const updated = await InterviewSession.findById(session._id);
    assert.equal(updated.transcript.length, 18);
    assert.ok(updated.summary.length > 0);
    assert.equal(updated.resumeContext, 'React + Node.js architecture');
  });

  it('emits bot_error with retryable=true rather than a fake question when Gemini fails in live chat', async () => {
    const { user, token } = await createUserAndToken('User E', 'usere@example.com');
    const session = await InterviewSession.create({
      user: user._id,
      role: 'Backend Engineer',
      resumeContext: 'Node.js resume'
    });

    globalThis.fetch = async () => ({
      ok: false,
      status: 503,
      text: async () => 'Service Unavailable'
    });

    const client = connectClient(token);
    await new Promise((resolve) => client.on('connect', resolve));

    await new Promise((resolve) => {
      client.emit('join_interview', { interviewId: session._id.toString() }, resolve);
    });

    let fakeMessageReceived = false;
    client.on('new_message', () => {
      fakeMessageReceived = true;
    });

    const botErrorPromise = new Promise((resolve) => {
      client.once('bot_error', resolve);
    });

    client.emit('chat_message', {
      interviewId: session._id.toString(),
      message: 'I designed a distributed cache using consistent hashing.'
    });

    const errPayload = await botErrorPromise;
    assert.equal(errPayload.retryable, true);
    assert.match(errPayload.message, /unavailable/i);
    assert.equal(fakeMessageReceived, false);

    const untouched = await InterviewSession.findById(session._id);
    assert.equal(untouched.transcript.length, 0);
  });
});
