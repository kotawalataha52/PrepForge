const express = require('express');
const pdfUpload = require('../middlewares/pdfUpload');
const { protect } = require('../middlewares/authMiddleware');
const { analyzeResume, rewriteResume, rescoreResume } = require('../controllers/resumeController');

module.exports = function createResumeRoutes(aiLimiter) {
  const router = express.Router();
  const limitMiddleware = aiLimiter || ((req, res, next) => next());

  router.post('/intel', protect, limitMiddleware, pdfUpload.single('resume'), analyzeResume);
  router.post('/rewrite', protect, limitMiddleware, pdfUpload.single('resume'), rewriteResume);
  router.post('/rescore', protect, limitMiddleware, express.json(), rescoreResume);

  return router;
};
