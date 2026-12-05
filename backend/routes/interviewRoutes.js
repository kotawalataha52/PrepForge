const express = require('express');
const pdfUpload = require('../middlewares/pdfUpload');
const {
  uploadResume,
  finishInterview,
  getHistory,
  getStats,
  getInterviewById
} = require('../controllers/interviewController');
const { protect } = require('../middlewares/authMiddleware');

module.exports = function createInterviewRoutes(aiLimiter) {
  const router = express.Router();
  const limitMiddleware = aiLimiter || ((req, res, next) => next());

  router.post('/upload-resume', protect, limitMiddleware, pdfUpload.single('resume'), uploadResume);
  router.post('/finish', protect, limitMiddleware, finishInterview);
  router.get('/history', protect, getHistory);
  router.get('/stats', protect, getStats);
  router.get('/:id', protect, getInterviewById);

  return router;
};
