const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const { io: Client } = require('socket.io-client');
const { connectTestDb, clearTestDb, closeTestDb } = require('./helpers/testSetup');
const { createApp } = require('../app');
const { initSocket } = require('../services/socketService');
const { classifyCandidateMessage, generateInterviewFeedback } = require('../services/geminiService');
const User = require('../models/User');
const InterviewSession = require('../models/InterviewSession');

describe('Phase 5 - Fair Conduct Detection & Thresholds', () => {
  let server;
  let ioServer;
  let port;
  let originalFetch;
  const openClients = [];

  before(async () => {
    await connectTestDb();
    const app = createApp();
    server = http.createServer(app);
    ioServer = initSocket(server, { throttleMs: 0 });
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
        // ignore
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

  async function setupSessionAndSocket() {
    const user = await User.create({
      name: 'Candidate',
      email: `cand-${Date.now()}-${Math.random()}@example.com`,
      password: 'Password123!'
    });
    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    const session = await InterviewSession.create({
      user: user._id,
      role: 'Backend Engineer',
      resumeContext: 'Node.js and algorithms'
    });

    const client = Client(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      reconnection: false,
      auth: { token }
    });
    openClients.push(client);
    await new Promise((resolve) => client.on('connect', resolve));

    const joinAck = await new Promise((resolve) => {
      client.emit('join_interview', { interviewId: session._id.toString() }, resolve);
    });
    assert.equal(joinAck.ok, true);

    return { session, client };
  }

  it('treats clarifying question "How should I handle duplicates?" as on-topic with 0 strikes', async () => {
    const { session, client } = await setupSessionAndSocket();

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
                  ? JSON.stringify({ onTopic: true, reason: 'Clarifying edge-case question about duplicates' })
                  : 'Good question — assume duplicates are allowed and preserve relative order.'
              }]
            }
          }]
        })
      };
    };

    const replyPromise = new Promise((resolve) => client.once('new_message', resolve));
    client.emit('chat_message', {
      interviewId: session._id.toString(),
      message: 'How should I handle duplicates?'
    });

    const msg = await replyPromise;
    assert.equal(msg.strikes, 0);

    const saved = await InterviewSession.findById(session._id);
    assert.equal(saved.strikes, 0);
    assert.equal(saved.status, 'active');
  });

  it('does not flag "play with a hash map" as off-topic', async () => {
    const { session, client } = await setupSessionAndSocket();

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
                  ? JSON.stringify({ onTopic: true, reason: 'Discussing hash map approach' })
                  : 'Walk me through how the hash map stores indices.'
              }]
            }
          }]
        })
      };
    };

    const replyPromise = new Promise((resolve) => client.once('new_message', resolve));
    client.emit('chat_message', {
      interviewId: session._id.toString(),
      message: 'Let me play with a hash map to track seen values in O(1) lookup time.'
    });

    const msg = await replyPromise;
    assert.equal(msg.strikes, 0);
  });

  it('never adds a strike when the conduct classifier fails', async () => {
    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      text: async () => 'Upstream error'
    });

    const classification = await classifyCandidateMessage('How are you?', 'Explain B+ Trees', 'Backend Engineer');
    assert.equal(classification.onTopic, true);
    assert.equal(classification.classifierFailed, true);

    const { session, client } = await setupSessionAndSocket();
    globalThis.fetch = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const isClassifier = Boolean(body.generationConfig?.responseSchema);
      if (isClassifier) {
        return { ok: false, status: 500, text: async () => 'Classifier down' };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: { parts: [{ text: 'Let us continue with the tree traversal question.' }] }
          }]
        })
      };
    };

    const replyPromise = new Promise((resolve) => client.once('new_message', resolve));
    client.emit('chat_message', {
      interviewId: session._id.toString(),
      message: 'Some ambiguous response'
    });

    const msg = await replyPromise;
    assert.equal(msg.strikes, 0);
  });

  it('warns at 2 consecutive off-topic turns and terminates only after 4 consecutive clear off-topic turns', async () => {
    const { session, client } = await setupSessionAndSocket();
    let onTopicNext = false;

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
                  ? JSON.stringify({
                    onTopic: onTopicNext,
                    reason: onTopicNext ? 'Technical answer' : 'Unrelated movie chatter'
                  })
                  : 'Please share your technical approach.'
              }]
            }
          }]
        })
      };
    };

    const sendTurn = (text) => new Promise((resolve) => {
      client.once('new_message', resolve);
      client.emit('chat_message', { interviewId: session._id.toString(), message: text });
    });

    // Off-topic #1 -> strike 1, no warning yet
    const m1 = await sendTurn('I prefer talking about movies');
    assert.equal(m1.strikes, 1);
    assert.ok(!m1.text.includes('CONDUCT WARNING'));

    // Off-topic #2 -> strike 2, warning issued
    const warningPromise = new Promise((resolve) => client.once('conduct_warning', resolve));
    const m2 = await sendTurn('Tell me your favorite movie instead');
    const warning = await warningPromise;
    assert.equal(m2.strikes, 2);
    assert.equal(warning.strikes, 2);
    assert.match(m2.text, /CONDUCT WARNING/i);

    // On-topic message resets consecutive off-topic strikes to 0
    onTopicNext = true;
    const mReset = await sendTurn('Okay, I will use Dijkstra with a min-heap for O(E log V).');
    assert.equal(mReset.strikes, 0);

    // Now 4 consecutive off-topic turns -> warn at 2, still active at 3, terminated at 4
    onTopicNext = false;
    const s1 = await sendTurn('Off topic 1');
    assert.equal(s1.strikes, 1);

    const s2 = await sendTurn('Off topic 2');
    assert.equal(s2.strikes, 2);
    assert.match(s2.text, /CONDUCT WARNING/i);

    const s3 = await sendTurn('Off topic 3');
    assert.equal(s3.strikes, 3);
    assert.equal(s3.isTermination, undefined);

    const termPromise = new Promise((resolve) => client.once('interview_terminated', resolve));
    const s4 = await sendTurn('Off topic 4');
    const termEvent = await termPromise;

    assert.equal(s4.strikes, 4);
    assert.equal(s4.isTermination, true);
    assert.equal(termEvent.score, 0);

    const finishedSession = await InterviewSession.findById(session._id);
    assert.equal(finishedSession.status, 'terminated');

    const terminatedGrade = await generateInterviewFeedback('Backend Engineer', finishedSession.transcript, { isTerminated: true });
    assert.equal(terminatedGrade.score, 0);
    assert.match(terminatedGrade.feedback, /terminated/i);
  });
});
