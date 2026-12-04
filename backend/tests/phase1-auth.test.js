const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { connectTestDb, clearTestDb, closeTestDb } = require('./helpers/testSetup');
const { createApp } = require('../app');
const { validateEnv } = require('../config/env');
const User = require('../models/User');

describe('Phase 1 - Auth & Input Hardening', () => {
  before(async () => {
    await connectTestDb();
  });

  beforeEach(async () => {
    await clearTestDb();
    process.env.JWT_SECRET = 'test_jwt_secret_must_be_long_enough_12345';
    delete process.env.JWT_EXPIRE;
    delete process.env.CLIENT_ORIGIN;
  });

  after(async () => {
    await closeTestDb();
  });

  it('throws at startup when JWT_SECRET is missing', () => {
    const saved = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;

    try {
      assert.throws(() => validateEnv(), /JWT_SECRET/i);
      assert.throws(() => createApp(), /JWT_SECRET/i);
    } finally {
      process.env.JWT_SECRET = saved;
    }
  });

  it('returns 401 and does not crash when token belongs to a deleted user', async () => {
    const app = createApp();
    const user = await User.create({
      name: 'Deleted Candidate',
      email: 'deleted@example.com',
      password: 'Password123!'
    });

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    await User.findByIdAndDelete(user._id);

    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);

    assert.equal(res.status, 401);
    assert.equal(res.body.success, false);
  });

  it('rejects NoSQL injection objects like {"$ne": null} with 400 on login and register', async () => {
    const app = createApp();

    const loginRes1 = await request(app)
      .post('/api/auth/login')
      .send({ email: { $ne: null }, password: { $ne: null } });
    assert.equal(loginRes1.status, 400);

    const loginRes2 = await request(app)
      .post('/api/auth/login')
      .send({ email: 'victim@example.com', password: { $ne: null } });
    assert.equal(loginRes2.status, 400);

    const regRes = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Attacker', email: { $ne: null }, password: 'Password123!' });
    assert.equal(regRes.status, 400);
  });

  it('rejects invalid input (short name, invalid email, password < 8) with 400', async () => {
    const app = createApp();

    const shortName = await request(app)
      .post('/api/auth/register')
      .send({ name: 'A', email: 'valid@example.com', password: 'Password123!' });
    assert.equal(shortName.status, 400);

    const longName = await request(app)
      .post('/api/auth/register')
      .send({ name: 'A'.repeat(61), email: 'valid@example.com', password: 'Password123!' });
    assert.equal(longName.status, 400);

    const badEmail = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Alice', email: 'not-an-email', password: 'Password123!' });
    assert.equal(badEmail.status, 400);

    const shortPassword = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Alice', email: 'alice@example.com', password: 'short' });
    assert.equal(shortPassword.status, 400);
  });

  it('issues JWT with 7d default expiry and restricts CORS to CLIENT_ORIGIN', async () => {
    process.env.CLIENT_ORIGIN = 'https://app.prepforge.test, https://admin.prepforge.test';
    const app = createApp();

    const regRes = await request(app)
      .post('/api/auth/register')
      .set('Origin', 'https://app.prepforge.test')
      .send({ name: 'Alice Smith', email: 'alice@example.com', password: 'Password123!' });

    assert.equal(regRes.status, 201);
    assert.equal(regRes.headers['access-control-allow-origin'], 'https://app.prepforge.test');

    const decoded = jwt.verify(regRes.body.token, process.env.JWT_SECRET);
    const sevenDaysSeconds = 7 * 24 * 60 * 60;
    assert.equal(decoded.exp - decoded.iat, sevenDaysSeconds);

    const blockedCors = await request(app)
      .get('/')
      .set('Origin', 'https://evil.example.com');
    assert.equal(blockedCors.headers['access-control-allow-origin'], undefined);
  });

  it('returns 429 after exceeding auth rate limit threshold', async () => {
    const app = createApp({ authRateLimitMax: 10 });

    for (let i = 0; i < 10; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: 'nobody@example.com', password: 'Password123!' });
      assert.equal(res.status, 401);
    }

    const throttledRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: 'Password123!' });
    assert.equal(throttledRes.status, 429);
  });
});
