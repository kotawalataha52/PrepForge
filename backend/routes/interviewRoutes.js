const express = require('express');
const pdfUpload = require('../middlewares/pdfUpload');
const {
  uploadResume,
  finishInterview,
  getHistory,
  getInterviewById
} = require('../controllers/interviewController');
const { protect } = require('../middlewares/authMiddleware');

const router = express.Router();

router.post('/upload-resume', protect, pdfUpload.single('resume'), uploadResume);
router.post('/finish', protect, finishInterview);
router.get('/history', protect, getHistory);
router.get('/:id', protect, getInterviewById);

module.exports = router;
