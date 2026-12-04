const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { connectTestDb, clearTestDb, closeTestDb, createSamplePdfBuffer } = require('./helpers/testSetup');
const { createApp } = require('../app');
const User = require('../models/User');
const InterviewSession = require('../models/InterviewSession');
const Interview = require('../models/Interview');

describe('Phase 2 & 6 - Server-Side Interview Sessions, History Pagination & Detail', () => {
  let app;
  let originalFetch;

  before(async () => {
    await connectTestDb();
    await InterviewSession.init();
  });

  beforeEach(async () => {
    await clearTestDb();
    originalFetch = globalThis.fetch;
    app = createApp({ authRateLimitMax: 100, aiRateLimitMax: 100 });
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

  function mockGeminiGradingSuccess() {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                score: 82,
                feedback: 'Candidate demonstrated solid backend knowledge and clear Big-O analysis.',
                strengths: ['Clear explanation of indexing'],
                improvements: ['Cover failure modes in more detail'],
                rubricBreakdown: {
                  technicalAccuracy: 84,
                  problemSolving: 80,
                  communication: 85,
                  codeEfficiency: 79
                }
              })
            }]
          }
        }]
      })
    });
  }

  it('upload-resume creates an InterviewSession and returns only { interviewId } without raw context', async () => {
    const { user, token } = await createUserAndToken('Alice', 'alice@example.com');
    const pdfBuffer = createSamplePdfBuffer('Alice built distributed Node.js APIs and PostgreSQL pipelines.');

    const res = await request(app)
      .post('/api/interview/upload-resume')
      .set('Authorization', `Bearer ${token}`)
      .field('role', 'Backend Engineer')
      .attach('resume', pdfBuffer, { filename: 'resume.pdf', contentType: 'application/pdf' });

    assert.equal(res.status, 200);
    assert.ok(res.body.data.interviewId);
    assert.equal(res.body.data.context, undefined);

    const session = await InterviewSession.findById(res.body.data.interviewId);
    assert.ok(session);
    assert.equal(session.user.toString(), user._id.toString());
    assert.equal(session.role, 'Backend Engineer');
    assert.equal(session.status, 'active');
    assert.match(session.resumeContext, /distributed Node\.js APIs/);
  });

  it('rejects finishing another user session with 403', async () => {
    const { user: userA } = await createUserAndToken('User A', 'usera@example.com');
    const { token: tokenB } = await createUserAndToken('User B', 'userb@example.com');

    const session = await InterviewSession.create({
      user: userA._id,
      role: 'Backend Engineer',
      resumeContext: 'Node.js resume',
      transcript: [{ sender: 'user', text: 'Answer' }, { sender: 'bot', text: 'Next question' }]
    });

    const res = await request(app)
      .post('/api/interview/finish')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ interviewId: session._id.toString() });

    assert.equal(res.status, 403);
  });

  it('rejects finishing the same session twice with 409', async () => {
    mockGeminiGradingSuccess();
    const { user, token } = await createUserAndToken('Alice', 'alice2@example.com');

    const session = await InterviewSession.create({
      user: user._id,
      role: 'Backend Engineer',
      resumeContext: 'Node.js resume',
      transcript: [
        { sender: 'user', text: 'I use B-Tree indexes for range scans.' },
        { sender: 'bot', text: 'Good. What about write amplification?' }
      ]
    });

    const first = await request(app)
      .post('/api/interview/finish')
      .set('Authorization', `Bearer ${token}`)
      .send({ interviewId: session._id.toString() });

    assert.equal(first.status, 201);
    assert.equal(first.body.data.score, 82);

    const second = await request(app)
      .post('/api/interview/finish')
      .set('Authorization', `Bearer ${token}`)
      .send({ interviewId: session._id.toString() });

    assert.equal(second.status, 409);
  });

  it('ignores client-supplied transcript, role, and isTerminated on finish', async () => {
    mockGeminiGradingSuccess();
    const { user, token } = await createUserAndToken('Alice', 'alice3@example.com');

    const session = await InterviewSession.create({
      user: user._id,
      role: 'Systems Engineer',
      resumeContext: 'C++ and Linux systems',
      transcript: [
        { sender: 'user', text: 'Real server-side candidate answer about virtual memory' },
        { sender: 'bot', text: 'Real server-side interviewer follow-up' }
      ]
    });

    const res = await request(app)
      .post('/api/interview/finish')
      .set('Authorization', `Bearer ${token}`)
      .send({
        interviewId: session._id.toString(),
        role: 'Tampered Role',
        isTerminated: true,
        transcript: [{ sender: 'user', text: 'Fake client transcript' }]
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.role, 'Systems Engineer');
    assert.equal(res.body.data.score, 82);
    assert.equal(res.body.data.transcript.length, 2);
    assert.equal(res.body.data.transcript[0].text, 'Real server-side candidate answer about virtual memory');
  });

  it('has a MongoDB TTL index on expiresAt with expireAfterSeconds: 0', async () => {
    const indexes = await InterviewSession.collection.indexes();
    const ttlIndex = indexes.find((idx) => idx.key && idx.key.expiresAt === 1);
    assert.ok(ttlIndex, 'Expected TTL index on expiresAt');
    assert.equal(ttlIndex.expireAfterSeconds, 0);
  });

  it('paginates GET /api/interview/history (limit <= 20), omits transcript, and provides GET /api/interview/:id detail', async () => {
    const { user, token } = await createUserAndToken('Alice', 'alice4@example.com');
    const { token: tokenOther } = await createUserAndToken('Other', 'other@example.com');

    const docs = [];
    for (let i = 1; i <= 25; i++) {
      docs.push({
        user: user._id,
        role: `Role ${i}`,
        score: 70 + (i % 20),
        feedback: `Feedback ${i}`,
        questionCount: 3,
        transcript: [{ sender: 'user', text: `Msg ${i}` }, { sender: 'bot', text: `Reply ${i}` }]
      });
    }
    const inserted = await Interview.insertMany(docs);

    const historyRes = await request(app)
      .get('/api/interview/history?page=2&limit=50')
      .set('Authorization', `Bearer ${token}`);

    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.body.pagination.page, 2);
    assert.equal(historyRes.body.pagination.limit, 20);
    assert.equal(historyRes.body.pagination.total, 25);
    assert.equal(historyRes.body.data.length, 5);
    assert.equal(historyRes.body.data[0].transcript, undefined);

    const targetId = inserted[0]._id.toString();
    const detailRes = await request(app)
      .get(`/api/interview/${targetId}`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.data.transcript.length, 2);

    const forbiddenDetail = await request(app)
      .get(`/api/interview/${targetId}`)
      .set('Authorization', `Bearer ${tokenOther}`);
    assert.equal(forbiddenDetail.status, 403);
  });
});
