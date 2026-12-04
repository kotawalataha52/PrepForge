const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const { validateEnv, getAllowedOrigins } = require('./config/env');
const createAuthRoutes = require('./routes/authRoutes');
const interviewRoutes = require('./routes/interviewRoutes');
const resumeRoutes = require('./routes/resumeRoutes');

function createApp(options = {}) {
  // Fail fast if required env vars (e.g. JWT_SECRET) are missing
  validateEnv();

  const app = express();

  app.use(express.json({ extended: false }));
  app.use(cors({
    origin: getAllowedOrigins(),
    credentials: true
  }));
  app.use(helmet());

  if (process.env.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: options.authRateLimitMax ?? 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: 'Too many authentication attempts. Please try again later.'
    }
  });

  const aiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: options.aiRateLimitMax ?? 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: 'Too many requests to AI endpoints. Please try again later.'
    }
  });

  app.use('/api/auth', createAuthRoutes(authLimiter));
  app.use('/api/interview', aiLimiter, interviewRoutes);
  app.use('/api/resume', aiLimiter, resumeRoutes);

  app.get('/', (req, res) => res.send('PrepForge API Running'));
  app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

  // Handle Multer and validation errors cleanly as JSON
  app.use((err, req, res, _next) => {
    if (err) {
      const status = err.statusCode || (err.name === 'MulterError' || err.message === 'Only .pdf format allowed!' ? 400 : 500);
      return res.status(status).json({
        success: false,
        message: err.message || 'Server error'
      });
    }
    return _next();
  });

  return app;
}

module.exports = { createApp };
