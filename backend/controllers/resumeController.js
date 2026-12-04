const {
  AIUnavailableError,
  analyzeResumeATS,
  rewriteAndTailorResume,
  rescoreTailoredResume
} = require('../services/geminiService');
const { hasPdfMagicBytes, parsePdfText } = require('../utils/pdfValidator');

function handleAiOrServerError(res, error, fallbackMessage) {
  if (error instanceof AIUnavailableError || error?.statusCode === 503) {
    return res.status(503).json({
      success: false,
      message: error.message || 'AI service is temporarily unavailable. Please try again shortly.'
    });
  }
  return res.status(500).json({
    success: false,
    message: `${fallbackMessage}: ${error?.message || 'Server error'}`
  });
}

/**
 * @desc    Analyze resume for ATS score & feedback
 * @route   POST /api/resume/intel
 * @access  Private
 */
exports.analyzeResume = async (req, res) => {
  if (!req.file || typeof req.body?.role !== 'string' || !req.body.role.trim()) {
    return res.status(400).json({ success: false, message: 'Please provide both a Resume PDF and a Target Role.' });
  }

  if (!hasPdfMagicBytes(req.file.buffer)) {
    return res.status(400).json({ success: false, message: 'Invalid PDF file. File signature does not match %PDF.' });
  }

  try {
    let pdfText = '';
    try {
      pdfText = await parsePdfText(req.file.buffer);
    } catch (pdfErr) {
      console.error('PDF parsing error:', pdfErr);
      return res.status(400).json({ success: false, message: 'Failed to read text from uploaded PDF. Please verify the file.' });
    }

    if (!pdfText || pdfText.length < 50) {
      return res.status(400).json({ success: false, message: 'Could not extract readable text from this PDF. Please ensure it is text-searchable.' });
    }

    const result = await analyzeResumeATS(pdfText, req.body.role.trim());

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    console.error('Critical Resume Intel Error:', error);
    return handleAiOrServerError(res, error, 'Failed to analyze resume');
  }
};

/**
 * @desc    Rewrite & Tailor Resume for a specific Job Description
 * @route   POST /api/resume/rewrite
 * @access  Private
 */
exports.rewriteResume = async (req, res) => {
  try {
    const { jobDescription, rawResumeText } = req.body;

    if (typeof jobDescription !== 'string' || jobDescription.trim().length < 20) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid Job Description with at least 20 characters.'
      });
    }

    let resumeContent = '';

    if (req.file) {
      if (!hasPdfMagicBytes(req.file.buffer)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid PDF file. File signature does not match %PDF.'
        });
      }
      try {
        resumeContent = await parsePdfText(req.file.buffer);
      } catch (pdfErr) {
        console.error('PDF parsing error:', pdfErr);
        return res.status(400).json({
          success: false,
          message: 'Failed to read text from uploaded PDF. Please verify the file.'
        });
      }
    } else if (typeof rawResumeText === 'string' && rawResumeText.trim().length > 30) {
      resumeContent = rawResumeText.trim();
    } else {
      return res.status(400).json({
        success: false,
        message: 'Please upload your existing Resume (PDF) or paste your resume content.'
      });
    }

    if (!resumeContent || resumeContent.length < 40) {
      return res.status(400).json({
        success: false,
        message: 'Resume content appears too short or unreadable. Please provide complete resume text.'
      });
    }

    const tailoredData = await rewriteAndTailorResume(resumeContent, jobDescription.trim());

    return res.status(200).json({
      success: true,
      data: tailoredData
    });
  } catch (error) {
    console.error('Resume Rewrite Error:', error);
    return handleAiOrServerError(res, error, 'Failed to rewrite and tailor resume');
  }
};

/**
 * @desc    Instant ATS Re-Score for Edited Tailored Resume
 * @route   POST /api/resume/rescore
 * @access  Private
 */
exports.rescoreResume = async (req, res) => {
  try {
    const { resumeData, jobDescription } = req.body;

    if (!resumeData || typeof resumeData !== 'object' || typeof jobDescription !== 'string' || !jobDescription.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please provide both the updated resume data and target job description.'
      });
    }

    const auditResult = await rescoreTailoredResume(resumeData, jobDescription.trim());

    return res.status(200).json({
      success: true,
      data: auditResult
    });
  } catch (error) {
    console.error('Resume Rescore Error:', error);
    return handleAiOrServerError(res, error, 'Failed to re-score resume');
  }
};
