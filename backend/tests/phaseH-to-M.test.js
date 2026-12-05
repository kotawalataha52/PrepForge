const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { io: Client } = require('socket.io-client');
const { connectTestDb, clearTestDb, closeTestDb } = require('./helpers/testSetup');
const { createApp } = require('../app');
const sessionLocks = require('../services/sessionLocks');
const {
  initSocket,
  extractQuestionTopic,
  buildCoveredTopicsList,
  MAX_HISTORY_MESSAGES,
  MAX_COVERED_TOPICS
} = require('../services/socketService');
const User = require('../models/User');
const InterviewSession = require('../models/InterviewSession');
const Interview = require('../models/Interview');

describe('Phases H-M - Login Limiter, Stale Grading Reclaim, Chat/Finish Consistency, Topics & Stats', () => {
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

  function mockGeminiGrading(score = 84) {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                score,
                feedback: 'Strong engineering fundamentals.',
                strengths: ['Clear explanations'],
                improvements: ['Cover more edge cases'],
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

  describe('Phase H - Separate Login & Register Limiters', () => {
    it('never returns 429 on 10+ successful logins, blocks after 10 failures even on valid login, and limits successful registers', async () => {
      const app = createApp({ authRateLimitMax: 10, registerRateLimitMax: 10 });

      await User.create({
        name: 'Lab Student',
        email: 'lab@example.com',
        password: 'Password123!'
      });

      // 12 successful logins from the same IP should all succeed
      for (let i = 0; i < 12; i++) {
        const res = await request(app)
          .post('/api/auth/login')
          .send({ email: 'lab@example.com', password: 'Password123!' });
        assert.equal(res.status, 200);
      }

      // 10 failed logins from the same IP consume the failure budget
      for (let i = 0; i < 10; i++) {
        const res = await request(app)
          .post('/api/auth/login')
          .send({ email: 'lab@example.com', password: 'WrongPassword!' });
        assert.equal(res.status, 401);
      }

      // 11th request (even with valid credentials) is now blocked with 429
      const blockedValid = await request(app)
        .post('/api/auth/login')
        .send({ email: 'lab@example.com', password: 'Password123!' });
      assert.equal(blockedValid.status, 429);

      // Register limiter counts ALL requests including successes
      for (let i = 0; i < 10; i++) {
        const res = await request(app)
          .post('/api/auth/register')
          .send({ name: `User ${i}`, email: `reg${i}@example.com`, password: 'Password123!' });
        assert.equal(res.status, 201);
      }

      const blockedReg = await request(app)
        .post('/api/auth/register')
        .send({ name: 'User 10', email: 'reg10@example.com', password: 'Password123!' });
      assert.equal(blockedReg.status, 429);
    });
  });

  describe('Phase I - Stale Grading Reclaim & Rollback', () => {
    it('reclaims a stale grading session (and scores terminated ones 0) while rejecting fresh grading with 409', async () => {
      mockGeminiGrading(87);
      const app = createApp({ gradingStaleMs: 5000, aiRateLimitMax: 50 });
      const { user, token } = await createUserAndToken('Reclaim User', 'reclaim@example.com');

      const staleActive = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js',
        status: 'grading',
        previousStatus: 'active',
        gradingStartedAt: new Date(Date.now() - 20000),
        transcript: [
          { sender: 'user', text: 'I use Redis.' },
          { sender: 'bot', text: 'How do you handle eviction?' }
        ]
      });

      const res1 = await request(app)
        .post('/api/interview/finish')
        .set('Authorization', `Bearer ${token}`)
        .send({ interviewId: staleActive._id.toString() });
      assert.equal(res1.status, 201);
      assert.equal(res1.body.data.score, 87);

      const finishedDoc = await InterviewSession.findById(staleActive._id);
      assert.equal(finishedDoc.status, 'finished');
      assert.equal(finishedDoc.gradingStartedAt, undefined);

      // Stale terminated session still scores 0
      const staleTerminated = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js',
        status: 'grading',
        previousStatus: 'terminated',
        gradingStartedAt: new Date(Date.now() - 20000),
        transcript: [{ sender: 'user', text: 'Off topic' }]
      });

      const resTerm = await request(app)
        .post('/api/interview/finish')
        .set('Authorization', `Bearer ${token}`)
        .send({ interviewId: staleTerminated._id.toString() });
      assert.equal(resTerm.status, 201);
      assert.equal(resTerm.body.data.score, 0);

      // Fresh grading session still returns 409
      const freshGrading = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js',
        status: 'grading',
        previousStatus: 'active',
        gradingStartedAt: new Date(),
        transcript: [{ sender: 'user', text: 'Answer' }]
      });

      const resFresh = await request(app)
        .post('/api/interview/finish')
        .set('Authorization', `Bearer ${token}`)
        .send({ interviewId: freshGrading._id.toString() });
      assert.equal(resFresh.status, 409);
    });

    it('creates exactly one Interview across two concurrent stale reclaim calls and restores previousStatus on failure', async () => {
      const app = createApp({ gradingStaleMs: 5000, aiRateLimitMax: 50 });
      const { user, token } = await createUserAndToken('Race User', 'race@example.com');

      const stale = await InterviewSession.create({
        user: user._id,
        role: 'Systems Engineer',
        resumeContext: 'Go',
        status: 'grading',
        previousStatus: 'active',
        gradingStartedAt: new Date(Date.now() - 20000),
        transcript: [
          { sender: 'user', text: 'Answer' },
          { sender: 'bot', text: 'Question?' }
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
                    score: 90,
                    feedback: 'Excellent.',
                    strengths: ['Concurrency'],
                    improvements: ['None'],
                    rubricBreakdown: {
                      technicalAccuracy: 90,
                      problemSolving: 90,
                      communication: 90,
                      codeEfficiency: 90
                    }
                  })
                }]
              }
            }]
          })
        };
      };

      const [r1, r2] = await Promise.all([
        request(app).post('/api/interview/finish').set('Authorization', `Bearer ${token}`).send({ interviewId: stale._id.toString() }),
        request(app).post('/api/interview/finish').set('Authorization', `Bearer ${token}`).send({ interviewId: stale._id.toString() })
      ]);

      assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);
      assert.equal(await Interview.countDocuments({ session: stale._id }), 1);

      // Failed grading restores previousStatus and clears gradingStartedAt
      const failSession = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js',
        status: 'grading',
        previousStatus: 'terminated',
        gradingStartedAt: new Date(Date.now() - 20000),
        transcript: [{ sender: 'user', text: 'Answer' }]
      });

      // Force failure by simulating active claim failure via active status + 503 AI failure
      const failActive = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js',
        status: 'active',
        transcript: [{ sender: 'user', text: 'Answer' }]
      });

      globalThis.fetch = async () => ({ ok: false, status: 503, text: async () => 'AI down' });

      const failRes = await request(app)
        .post('/api/interview/finish')
        .set('Authorization', `Bearer ${token}`)
        .send({ interviewId: failActive._id.toString() });

      assert.equal(failRes.status, 503);
      const afterFail = await InterviewSession.findById(failActive._id);
      assert.equal(afterFail.status, 'active');
      assert.equal(afterFail.gradingStartedAt, undefined);

      // Verify failSession is untouched until finished
      assert.equal((await InterviewSession.findById(failSession._id)).status, 'grading');
    });
  });

  describe('Phase J - Chat / Finish Consistency', () => {
    let server;
    let ioServer;
    let port;
    const openClients = [];

    afterEach(async () => {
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
    });

    it('returns 409 from /finish while chat reply is in flight and rejects chat write if session leaves active during generation', async () => {
      const app = createApp({ aiRateLimitMax: 50 });
      server = http.createServer(app);
      ioServer = initSocket(server, { throttleMs: 0 });
      await new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          port = server.address().port;
          resolve();
        });
      });

      const { user, token } = await createUserAndToken('Lock User', 'lock@example.com');
      const session = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js'
      });

      let resolveGemini;
      const geminiStarted = new Promise((r) => {
        globalThis.fetch = async (_url, opts) => {
          const body = JSON.parse(opts.body);
          const isClassifier = Boolean(body.generationConfig?.responseSchema);
          if (!isClassifier) {
            r();
            await new Promise((res) => {
              resolveGemini = res;
            });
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
                      : 'How would you optimize that query?'
                  }]
                }
              }]
            })
          };
        };
      });

      const client = Client(`http://127.0.0.1:${port}`, {
        transports: ['websocket'],
        reconnection: false,
        auth: { token }
      });
      openClients.push(client);
      await new Promise((resolve) => client.on('connect', resolve));
      await new Promise((resolve) => client.emit('join_interview', { interviewId: session._id.toString() }, resolve));

      let gotNewMessage = false;
      client.on('new_message', () => {
        gotNewMessage = true;
      });
      const botErrPromise = new Promise((resolve) => client.once('bot_error', resolve));

      const chatAckPromise = new Promise((resolve) => {
        client.emit('chat_message', { interviewId: session._id.toString(), message: 'My answer' }, resolve);
      });

      await geminiStarted;

      // While chat is in flight, /finish must return 409 and create no Interview
      assert.equal(sessionLocks.isBusy(session._id), true);
      const finishInFlight = await request(app)
        .post('/api/interview/finish')
        .set('Authorization', `Bearer ${token}`)
        .send({ interviewId: session._id.toString() });

      assert.equal(finishInFlight.status, 409);
      assert.match(finishInFlight.body.message, /still responding/i);
      assert.equal(await Interview.countDocuments({ session: session._id }), 0);

      // Simulate session leaving 'active' before Gemini finishes generating
      await InterviewSession.findByIdAndUpdate(session._id, { $set: { status: 'grading' } });
      resolveGemini();

      const chatAck = await chatAckPromise;
      const botErr = await botErrPromise;
      assert.equal(chatAck.ok, false);
      assert.equal(botErr.retryable, false);
      assert.match(botErr.message, /finalized/i);
      assert.equal(gotNewMessage, false);
      assert.equal(sessionLocks.isBusy(session._id), false);

      const unchanged = await InterviewSession.findById(session._id);
      assert.equal(unchanged.transcript.length, 0);
    });

    it('releases session lock after AI errors', async () => {
      const app = createApp();
      server = http.createServer(app);
      ioServer = initSocket(server, { throttleMs: 0 });
      await new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          port = server.address().port;
          resolve();
        });
      });

      const { user, token } = await createUserAndToken('Err Lock User', 'errlock@example.com');
      const session = await InterviewSession.create({
        user: user._id,
        role: 'Backend Engineer',
        resumeContext: 'Node.js'
      });

      globalThis.fetch = async () => ({ ok: false, status: 503, text: async () => 'Down' });

      const client = Client(`http://127.0.0.1:${port}`, {
        transports: ['websocket'],
        reconnection: false,
        auth: { token }
      });
      openClients.push(client);
      await new Promise((resolve) => client.on('connect', resolve));
      await new Promise((resolve) => client.emit('join_interview', { interviewId: session._id.toString() }, resolve));

      const ack = await new Promise((resolve) => {
        client.emit('chat_message', { interviewId: session._id.toString(), message: 'Test' }, resolve);
      });

      assert.equal(ack.ok, false);
      assert.equal(sessionLocks.isBusy(session._id), false);
    });
  });

  describe('Phase K - Question Extraction & 40-Line Topics Memory', () => {
    it('extracts the last question sentence, preserves 40 topics oldest-first, keeps legacy summary lines, and caps recent history at 12', () => {
      assert.equal(MAX_HISTORY_MESSAGES, 12);
      assert.equal(MAX_COVERED_TOPICS, 40);

      const extracted = extractQuestionTopic('Good job on that. Now, how would you detect a cycle in a linked list?');
      assert.equal(extracted, 'Now, how would you detect a cycle in a linked list?');

      // Legacy summary lines without '?' still load cleanly alongside 40 exchanges
      const legacySummary = 'Welcome to your interview. Let us discuss your Node.js project.';
      const transcript40 = [];
      for (let i = 1; i <= 40; i++) {
        transcript40.push({ sender: 'user', text: `Candidate reply ${i}` });
        transcript40.push({ sender: 'bot', text: `Nice work on #${i - 1}. How does topic #${i} work?` });
      }

      const topics = buildCoveredTopicsList(transcript40, legacySummary);
      const lines = topics.split('\n');
      assert.equal(lines.length, 40);
      assert.equal(lines[0], legacySummary);
      assert.equal(lines[1], 'How does topic #1 work?');

      // Without legacy line, all 40 exchanges fit and question 1 is preserved
      const topicsNoLegacy = buildCoveredTopicsList(transcript40);
      const linesNoLegacy = topicsNoLegacy.split('\n');
      assert.equal(linesNoLegacy.length, 40);
      assert.equal(linesNoLegacy[0], 'How does topic #1 work?');
      assert.equal(linesNoLegacy[39], 'How does topic #40 work?');
    });
  });

  describe('Phase L - Dashboard Stats Endpoint', () => {
    it('returns aggregated stats across >20 interviews, excludes other users, returns zeros when empty, requires auth, and is not captured by /:id', async () => {
      const app = createApp({ aiRateLimitMax: 1 });
      const { user: userA, token: tokenA } = await createUserAndToken('Stats A', 'statsa@example.com');
      const { user: userB, token: tokenB } = await createUserAndToken('Stats B', 'statsb@example.com');
      const { token: tokenEmpty } = await createUserAndToken('Empty User', 'empty@example.com');

      // 25 interviews for user A: scores 50..74 (sum = 25 * 62 = 1550, avg = 62, best = 74)
      const docsA = [];
      for (let i = 0; i < 25; i++) {
        docsA.push({
          user: userA._id,
          role: 'Backend Engineer',
          score: 50 + i,
          feedback: 'Feedback',
          transcript: []
        });
      }
      await Interview.insertMany(docsA);

      // Other user has score 100 — must NOT leak into userA's stats
      await Interview.create({
        user: userB._id,
        role: 'Staff Engineer',
        score: 100,
        feedback: 'Perfect',
        transcript: []
      });

      // Unauthenticated -> 401
      const unauth = await request(app).get('/api/interview/stats');
      assert.equal(unauth.status, 401);

      // Call /stats multiple times even with aiRateLimitMax: 1 to prove it is NOT AI-rate-limited
      const resA1 = await request(app).get('/api/interview/stats').set('Authorization', `Bearer ${tokenA}`);
      const resA2 = await request(app).get('/api/interview/stats').set('Authorization', `Bearer ${tokenA}`);
      assert.equal(resA1.status, 200);
      assert.equal(resA2.status, 200);
      assert.deepEqual(resA1.body.data, { total: 25, averageScore: 62, bestScore: 74 });

      const resB = await request(app).get('/api/interview/stats').set('Authorization', `Bearer ${tokenB}`);
      assert.equal(resB.status, 200);
      assert.deepEqual(resB.body.data, { total: 1, averageScore: 100, bestScore: 100 });

      const resEmpty = await request(app).get('/api/interview/stats').set('Authorization', `Bearer ${tokenEmpty}`);
      assert.equal(resEmpty.status, 200);
      assert.deepEqual(resEmpty.body.data, { total: 0, averageScore: 0, bestScore: 0 });
    });
  });
});
