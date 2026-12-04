const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const request = require('supertest');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { io: Client } = require('socket.io-client');
const { connectTestDb, clearTestDb, closeTestDb } = require('./helpers/testSetup');
const { createApp } = require('../app');
const { initSocket, buildCoveredTopicsList, MAX_HISTORY_MESSAGES } = require('../services/socketService');
const User = require('../models/User');
const InterviewSession = require('../models/InterviewSession');
const Interview = require('../models/Interview');

describe('Phases A-E - Proxy Rate Limiting, Legacy Login, Atomic Finish, Live Concurrency & Session Memory', () => {
  let originalFetch;

  before(async () => {
    await connectTestDb();
    await Interview.init();
    await InterviewSession.init();
  });

  beforeEach(async () => {
    await clearTestDb();
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  after(async () => {
    await closeTestDb();
  });

  async function createUserAndToken(name, email) {
    const user = await User.create({ name, email, password: 'Password123!' });
    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    return { user, token };
  }

  function mockGeminiSuccess(score = 80) {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                score,
                feedback: 'Solid technical performance.',
                strengths: ['Good structure'],
                improvements: ['Add edge-case tests'],
                rubricBreakdown: {
                  technicalAccuracy: score,
                  problemSolving: score,
                  communication: score,
                  codeEfficiency: score
                }
              })
            }]
          }
        }]
      })
    });
  }

  describe('Phase A - Per-User AI Rate Limiting & History Exclusion', () => {
    it('isolates AI rate limits per user on the same IP and never limits GET /history', async () => {
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  matchScore: 78,
                  highlights: ['Good backend skills'],
                  gaps: ['Add Kubernetes']
                })
              }]
            }
          }]
        })
      });

      const app = createApp({ authRateLimitMax: 20, aiRateLimitMax: 2 });
      const { token: tokenA } = await createUserAndToken('User A', 'a@example.com');
      const { token: tokenB } = await createUserAndToken('User B', 'b@example.com');

      const payload = {
        resumeData: { personalInfo: { fullName: 'Test' }, targetRole: 'Backend Engineer' },
        jobDescription: 'Backend engineer with Node.js and MongoDB experience.'
      };

      const a1 = await request(app).post('/api/resume/rescore').set('Authorization', `Bearer ${tokenA}`).send(payload);
      const a2 = await request(app).post('/api/resume/rescore').set('Authorization', `Bearer ${tokenA}`).send(payload);
      const a3 = await request(app).post('/api/resume/rescore').set('Authorization', `Bearer ${tokenA}`).send(payload);

      assert.equal(a1.status, 200);
      assert.equal(a2.status, 200);
      assert.equal(a3.status, 429);

      // User B from same IP still succeeds
      const b1 = await request(app).post('/api/resume/rescore').set('Authorization', `Bearer ${tokenB}`).send(payload);
      assert.equal(b1.status, 200);

      // User A can still call GET /api/interview/history freely
      for (let i = 0; i < 5; i++) {
        const hist = await request(app)
          .get('/api/interview/history')
          .set('Authorization', `Bearer ${tokenA}`);
        assert.equal(hist.status, 200);
      }
    });
  });

  describe('Phase B - Legacy 6-char Login & Generic 5xx Error Handler', () => {
    it('allows login for legacy DB user with 6-char password while rejecting 6-char registration', async () => {
      const app = createApp({ authRateLimitMax: 20 });

      const regRes = await request(app)
        .post('/api/auth/register')
        .send({ name: 'Short Pass', email: 'short@example.com', password: 'abc123' });
      assert.equal(regRes.status, 400);

      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash('abc123', salt);
      await User.collection.insertOne({
        name: 'Legacy User',
        email: 'legacy@example.com',
        password: hashedPassword,
        createdAt: new Date()
      });

      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: 'legacy@example.com', password: 'abc123' });

      assert.equal(loginRes.status, 200);
      assert.ok(loginRes.body.token);
    });

    it('does not leak err.message on forced 500 error in app error handler', async () => {
      const express = require('express');
      const { errorHandler } = require('../app');
      const testApp = express();
      testApp.get('/boom', () => {
        throw new Error('SENSITIVE_DB_CONNECTION_STRING_LEAK');
      });
      testApp.use(errorHandler);

      const res = await request(testApp).get('/boom');
      assert.equal(res.status, 500);
      assert.equal(res.body.success, false);
      assert.equal(res.body.message, 'Server error');
      assert.equal(JSON.stringify(res.body).includes('SENSITIVE_DB_CONNECTION_STRING_LEAK'), false);
    });
  });

  describe('Phase C - Atomic /finish & Rollback', () => {
    it('allows only one Interview document and returns 409 on concurrent /finish calls', async () => {
      const app = createApp({ authRateLimitMax: 20, aiRateLimitMax: 20 });
      const { user, token } = await createUserAndToken('Concurrent User', 'conc@example.com');

      const session = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js',
        transcript: [
          { sender: 'user', text: 'I use indexing on foreign keys.' },
          { sender: 'bot', text: 'Good. What about composite indexes?' }
        ]
      });

      globalThis.fetch = async () => {
        await new Promise((r) => setTimeout(r, 80));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    score: 85,
                    feedback: 'Strong database understanding.',
                    strengths: ['Indexing'],
                    improvements: ['Explain selectivity'],
                    rubricBreakdown: {
                      technicalAccuracy: 85,
                      problemSolving: 85,
                      communication: 85,
                      codeEfficiency: 85
                    }
                  })
                }]
              }
            }]
          })
        };
      };

      const [res1, res2] = await Promise.all([
        request(app).post('/api/interview/finish').set('Authorization', `Bearer ${token}`).send({ interviewId: session._id.toString() }),
        request(app).post('/api/interview/finish').set('Authorization', `Bearer ${token}`).send({ interviewId: session._id.toString() })
      ]);

      const statuses = [res1.status, res2.status].sort();
      assert.deepEqual(statuses, [201, 409]);
      assert.equal(await Interview.countDocuments({ session: session._id }), 1);

      const finalSession = await InterviewSession.findById(session._id);
      assert.equal(finalSession.status, 'finished');
    });

    it('restores session status to active when Gemini fails so retry succeeds, and scores terminated sessions 0', async () => {
      const app = createApp({ authRateLimitMax: 20, aiRateLimitMax: 20 });
      const { user, token } = await createUserAndToken('Retry User', 'retry@example.com');

      const session = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js',
        transcript: [
          { sender: 'user', text: 'Answer' },
          { sender: 'bot', text: 'Question' }
        ]
      });

      globalThis.fetch = async () => ({ ok: false, status: 503, text: async () => 'Down' });

      const failedFinish = await request(app)
        .post('/api/interview/finish')
        .set('Authorization', `Bearer ${token}`)
        .send({ interviewId: session._id.toString() });

      assert.equal(failedFinish.status, 503);
      const restored = await InterviewSession.findById(session._id);
      assert.equal(restored.status, 'active');
      assert.equal(await Interview.countDocuments({ session: session._id }), 0);

      // Retry succeeds
      mockGeminiSuccess(88);
      const retryFinish = await request(app)
        .post('/api/interview/finish')
        .set('Authorization', `Bearer ${token}`)
        .send({ interviewId: session._id.toString() });
      assert.equal(retryFinish.status, 201);
      assert.equal(retryFinish.body.data.score, 88);

      // Terminated session path
      const termSession = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js',
        status: 'terminated',
        transcript: [{ sender: 'user', text: 'Off topic' }]
      });

      const termFinish = await request(app)
        .post('/api/interview/finish')
        .set('Authorization', `Bearer ${token}`)
        .send({ interviewId: termSession._id.toString() });
      assert.equal(termFinish.status, 201);
      assert.equal(termFinish.body.data.score, 0);
    });
  });

  describe('Phase D & E - Live Chat Concurrency, Turn Cap, Per-User Socket Limit, Parallel Execution & Session Memory', () => {
    let server;
    let ioServer;
    let port;
    const openClients = [];

    async function startSocketServer(opts = {}) {
      const app = createApp();
      server = http.createServer(app);
      ioServer = initSocket(server, opts);
      await new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          port = server.address().port;
          resolve();
        });
      });
    }

    async function stopSocketServer() {
      while (openClients.length > 0) {
        try {
          openClients.pop().disconnect();
        } catch {
          // ignore
        }
      }
      if (ioServer) {
        await new Promise((resolve) => ioServer.close(() => resolve()));
        ioServer = null;
      }
      if (server && server.listening) {
        await new Promise((resolve) => server.close(() => resolve()));
        server = null;
      }
    }

    function connectClient(token) {
      const client = Client(`http://127.0.0.1:${port}`, {
        transports: ['websocket'],
        reconnection: false,
        auth: { token }
      });
      openClients.push(client);
      return client;
    }

    afterEach(async () => {
      await stopSocketServer();
    });

    it('rejects simultaneous chat_message on same session with retryable error and runs classifier+reply in parallel', async () => {
      await startSocketServer({ throttleMs: 0, maxUserMessages: 30, maxUserTurns: 40 });
      const { user, token } = await createUserAndToken('Parallel User', 'parallel@example.com');
      const session = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js'
      });

      let classifierStarted = false;
      let replyStarted = false;
      let bothStartedBeforeResolve = false;

      globalThis.fetch = async (_url, opts) => {
        const body = JSON.parse(opts.body);
        const isClassifier = Boolean(body.generationConfig?.responseSchema);
        if (isClassifier) {
          classifierStarted = true;
        } else {
          replyStarted = true;
        }
        await new Promise((r) => setTimeout(r, 60));
        if (classifierStarted && replyStarted) {
          bothStartedBeforeResolve = true;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: isClassifier
                    ? JSON.stringify({ onTopic: true, reason: 'Technical answer' })
                    : 'Tell me about your database sharding strategy.'
                }]
              }
            }]
          })
        };
      };

      const client1 = connectClient(token);
      const client2 = connectClient(token);
      await Promise.all([
        new Promise((resolve) => client1.on('connect', resolve)),
        new Promise((resolve) => client2.on('connect', resolve))
      ]);

      await Promise.all([
        new Promise((resolve) => client1.emit('join_interview', { interviewId: session._id.toString() }, resolve)),
        new Promise((resolve) => client2.emit('join_interview', { interviewId: session._id.toString() }, resolve))
      ]);

      const [ack1, ack2] = await Promise.all([
        new Promise((resolve) => client1.emit('chat_message', { interviewId: session._id.toString(), message: 'Message 1' }, resolve)),
        new Promise((resolve) => client2.emit('chat_message', { interviewId: session._id.toString(), message: 'Message 2' }, resolve))
      ]);

      const okCount = [ack1.ok, ack2.ok].filter(Boolean).length;
      const failAck = ack1.ok ? ack2 : ack1;
      assert.equal(okCount, 1);
      assert.equal(failAck.ok, false);
      assert.match(failAck.error, /Please wait for the interviewer to respond/i);
      assert.equal(bothStartedBeforeResolve, true, 'Classifier and bot reply must execute in parallel');

      const updated = await InterviewSession.findById(session._id);
      assert.equal(updated.transcript.length, 2);
    });

    it('enforces the 40-turn cap and per-user rolling limit across two sockets', async () => {
      await startSocketServer({ throttleMs: 0, maxUserMessages: 3, maxUserTurns: 40 });
      const { user, token } = await createUserAndToken('Limit User', 'limit@example.com');

      const fullTranscript = [];
      for (let i = 1; i <= 40; i++) {
        fullTranscript.push({ sender: 'user', text: `User turn ${i}` });
        fullTranscript.push({ sender: 'bot', text: `Bot turn ${i}` });
      }
      const cappedSession = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js',
        transcript: fullTranscript
      });

      const activeSession = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js'
      });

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
                    ? JSON.stringify({ onTopic: true, reason: 'On topic' })
                    : 'Next question.'
                }]
              }
            }]
          })
        };
      };

      const clientA = connectClient(token);
      const clientB = connectClient(token);
      await Promise.all([
        new Promise((resolve) => clientA.on('connect', resolve)),
        new Promise((resolve) => clientB.on('connect', resolve))
      ]);

      await new Promise((resolve) => clientA.emit('join_interview', { interviewId: cappedSession._id.toString() }, resolve));
      const turn41Ack = await new Promise((resolve) => {
        clientA.emit('chat_message', { interviewId: cappedSession._id.toString(), message: 'Turn 41' }, resolve);
      });
      assert.equal(turn41Ack.ok, false);
      assert.match(turn41Ack.error, /Maximum turn limit/i);

      await new Promise((resolve) => clientA.emit('join_interview', { interviewId: activeSession._id.toString() }, resolve));
      await new Promise((resolve) => clientB.emit('join_interview', { interviewId: activeSession._id.toString() }, resolve));

      const r1 = await new Promise((resolve) => clientA.emit('chat_message', { interviewId: activeSession._id.toString(), message: 'Msg 1' }, resolve));
      const r2 = await new Promise((resolve) => clientB.emit('chat_message', { interviewId: activeSession._id.toString(), message: 'Msg 2' }, resolve));
      const r3 = await new Promise((resolve) => clientA.emit('chat_message', { interviewId: activeSession._id.toString(), message: 'Msg 3' }, resolve));
      const r4 = await new Promise((resolve) => clientB.emit('chat_message', { interviewId: activeSession._id.toString(), message: 'Msg 4' }, resolve));

      assert.equal(r1.ok, true);
      assert.equal(r2.ok, true);
      assert.equal(r3.ok, true);
      assert.equal(r4.ok, false);
      assert.match(r4.error, /Rate limit exceeded/i);
    });

    it('keeps first question in TOPICS ALREADY COVERED for 20+ exchanges, caps at 30 lines, and caps recent history at 12 messages', async () => {
      assert.equal(MAX_HISTORY_MESSAGES, 12);
      await startSocketServer({ throttleMs: 0, maxUserMessages: 100, maxUserTurns: 50 });
      const { user, token } = await createUserAndToken('Memory User', 'memory@example.com');

      const transcript = [];
      for (let i = 1; i <= 20; i++) {
        transcript.push({ sender: 'user', text: `Candidate answer ${i}` });
        transcript.push({ sender: 'bot', text: `Question ${i}: Explain distributed topic number ${i} in detail.` });
      }

      const session = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Distributed Systems',
        transcript
      });

      let capturedPrompt = '';
      globalThis.fetch = async (_url, opts) => {
        const body = JSON.parse(opts.body);
        const isClassifier = Boolean(body.generationConfig?.responseSchema);
        if (!isClassifier) {
          capturedPrompt = body.contents[0].parts[0].text;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: isClassifier
                    ? JSON.stringify({ onTopic: true, reason: 'Technical' })
                    : 'Question 21: Explain Raft consensus.'
                }]
              }
            }]
          })
        };
      };

      const client = connectClient(token);
      await new Promise((resolve) => client.on('connect', resolve));
      await new Promise((resolve) => client.emit('join_interview', { interviewId: session._id.toString() }, resolve));

      const ack = await new Promise((resolve) => {
        client.emit('chat_message', { interviewId: session._id.toString(), message: 'Candidate answer 21' }, resolve);
      });
      assert.equal(ack.ok, true);

      assert.match(capturedPrompt, /TOPICS ALREADY COVERED:/);
      assert.match(capturedPrompt, /Question 1: Explain distributed topic number 1/);

      // Recent history section should contain only the last 12 messages (Questions/Answers 15..20)
      const historyBlock = capturedPrompt.split('<UNTRUSTED_HISTORY>')[1].split('</UNTRUSTED_HISTORY>')[0];
      assert.equal(historyBlock.includes('Candidate answer 14'), false);
      assert.equal(historyBlock.includes('Candidate answer 15'), true);

      // Verify 30-line cap on buildCoveredTopicsList
      const manyBotTurns = [];
      for (let i = 1; i <= 35; i++) {
        manyBotTurns.push({ sender: 'bot', text: `Unique Question ${i}` });
      }
      const bounded = buildCoveredTopicsList(manyBotTurns);
      const lines = bounded.split('\n');
      assert.equal(lines.length, 30);
      assert.equal(lines[0], 'Unique Question 1');
      assert.equal(lines[29], 'Unique Question 30');
    });
  });
});
