const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { validateEnv, getAllowedOrigins } = require('./config/env');
const createAuthRoutes = require('./routes/authRoutes');
const createInterviewRoutes = require('./routes/interviewRoutes');
const createResumeRoutes = require('./routes/resumeRoutes');

// Handle errors without leaking internal 5xx error messages
function errorHandler(err, req, res, _next) {
  if (err) {
    const isClientUploadError = err.name === 'MulterError' || err.message === 'Only .pdf format allowed!';
    const status = err.statusCode || (isClientUploadError ? 400 : 500);
    if (status >= 500) {
      console.error('Unhandled server error:', err);
      return res.status(status).json({
        success: false,
        message: 'Server error'
      });
    }
    return res.status(status).json({
      success: false,
      message: err.message || 'Bad request'
    });
  }
  return _next();
}

function createApp(options = {}) {
  // Fail fast if required env vars (e.g. JWT_SECRET) are missing
  validateEnv();

  const app = express();

  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS) || 0);
  if (options.gradingStaleMs !== undefined) {
    app.locals.gradingStaleMs = options.gradingStaleMs;
  }

  app.use(express.json({ extended: false }));
  app.use(cors({
    origin: getAllowedOrigins(),
    credentials: true
  }));
  app.use(helmet());

  if (process.env.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: options.authRateLimitMax ?? 10,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: 'Too many authentication attempts. Please try again later.'
    }
  });

  const registerLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: options.registerRateLimitMax ?? 10,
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
    keyGenerator: (req) => req.user?.id || req.user?._id?.toString() || ipKeyGenerator(req.ip),
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: 'Too many requests to AI endpoints. Please try again later.'
    }
  });

  app.use('/api/auth', createAuthRoutes({ loginLimiter, registerLimiter }));
  app.use('/api/interview', createInterviewRoutes(aiLimiter));
  app.use('/api/resume', createResumeRoutes(aiLimiter));

  app.get('/', (req, res) => res.send('PrepForge API Running'));
  app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

  app.use(errorHandler);

  return app;
}

module.exports = { createApp, errorHandler };
