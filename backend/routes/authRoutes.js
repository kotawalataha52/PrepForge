const express = require('express');
const { body, validationResult } = require('express-validator');
const { registerUser, loginUser, getMe } = require('../controllers/authController');
const { protect } = require('../middlewares/authMiddleware');

function handleValidationErrors(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      message: errors.array()[0].msg,
      errors: errors.array()
    });
  }
  next();
}

const registerValidation = [
  body('name')
    .isString().withMessage('Name must be a string').bail()
    .trim()
    .isLength({ min: 2, max: 60 }).withMessage('Name must be between 2 and 60 characters'),
  body('email')
    .isString().withMessage('Email must be a string').bail()
    .trim()
    .isEmail().withMessage('Please provide a valid email'),
  body('password')
    .isString().withMessage('Password must be a string').bail()
    .isLength({ min: 8, max: 128 }).withMessage('Password must be between 8 and 128 characters'),
  handleValidationErrors
];

const loginValidation = [
  body('email')
    .isString().withMessage('Email must be a string').bail()
    .trim()
    .isEmail().withMessage('Please provide a valid email'),
  body('password')
    .isString().withMessage('Password must be a string').bail()
    .isLength({ min: 1, max: 128 }).withMessage('Password must be between 1 and 128 characters'),
  handleValidationErrors
];

module.exports = function createAuthRoutes(limiters = {}) {
  const router = express.Router();
  const noop = (req, res, next) => next();
  const { loginLimiter, registerLimiter } = limiters || {};

  router.post('/register', registerLimiter || noop, registerValidation, registerUser);
  router.post('/login', loginLimiter || noop, loginValidation, loginUser);
  router.get('/me', protect, getMe);

  return router;
};
