const express = require('express');
const pdfUpload = require('../middlewares/pdfUpload');
const { protect } = require('../middlewares/authMiddleware');
const { analyzeResume, rewriteResume, rescoreResume } = require('../controllers/resumeController');

const router = express.Router();

router.post('/intel', protect, pdfUpload.single('resume'), analyzeResume);
router.post('/rewrite', protect, pdfUpload.single('resume'), rewriteResume);
router.post('/rescore', protect, express.json(), rescoreResume);

module.exports = router;
