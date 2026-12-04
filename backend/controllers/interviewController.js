const mongoose = require('mongoose');
const Interview = require('../models/Interview');
const InterviewSession = require('../models/InterviewSession');
const {
  AIUnavailableError,
  gradeInterviewTranscript,
  summarizeResumeForInterview
} = require('../services/geminiService');
const { hasPdfMagicBytes, parsePdfText } = require('../utils/pdfValidator');

const RESUME_SUMMARIZE_THRESHOLD = 6000;

// @desc    Upload resume and create a server-side InterviewSession
// @route   POST /api/interview/upload-resume
// @access  Private
exports.uploadResume = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Please upload a PDF resume.' });
    }

    if (!hasPdfMagicBytes(req.file.buffer)) {
      return res.status(400).json({ success: false, message: 'Invalid PDF file. File signature does not match %PDF.' });
    }

    const { role } = req.body;
    if (typeof role !== 'string' || !role.trim()) {
      return res.status(400).json({ success: false, message: 'Please specify the role you are interviewing for.' });
    }

    const cleanRole = role.trim();
    let pdfText = '';

    try {
      pdfText = await parsePdfText(req.file.buffer);
    } catch (parseError) {
      console.error('PDF Parse Error:', parseError);
      return res.status(400).json({
        success: false,
        message: 'Could not parse the PDF correctly. Please ensure it is a valid text-searchable PDF.'
      });
    }

    if (!pdfText) {
      return res.status(400).json({
        success: false,
        message: 'Could not extract readable text from this PDF. Please ensure it is text-searchable.'
      });
    }

    const resumeSummaryOrFull = pdfText.length > RESUME_SUMMARIZE_THRESHOLD
      ? await summarizeResumeForInterview(pdfText, cleanRole)
      : pdfText;

    const systemPromptContext = `Target Role: ${cleanRole}\nResume Content:\n${resumeSummaryOrFull}`;

    const session = await InterviewSession.create({
      user: req.user._id,
      role: cleanRole,
      resumeContext: systemPromptContext,
      status: 'active'
    });

    return res.status(200).json({
      success: true,
      data: {
        interviewId: session._id
      }
    });
  } catch (error) {
    console.error('Upload Error:', error);
    if (error instanceof AIUnavailableError || error?.statusCode === 503) {
      return res.status(503).json({
        success: false,
        message: error.message || 'AI service is temporarily unavailable. Please try again shortly.'
      });
    }
    return res.status(500).json({ success: false, message: 'Server error processing the resume' });
  }
};

// @desc    Grade the server-side session transcript using AI and save Interview result
// @route   POST /api/interview/finish
// @access  Private
exports.finishInterview = async (req, res) => {
  try {
    const { interviewId } = req.body || {};

    if (!interviewId || typeof interviewId !== 'string' || !mongoose.Types.ObjectId.isValid(interviewId)) {
      return res.status(400).json({ success: false, message: 'Valid interviewId is required.' });
    }

    const session = await InterviewSession.findById(interviewId);
    if (!session) {
      return res.status(404).json({ success: false, message: 'Interview session not found.' });
    }

    if (session.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized to finish this interview session.' });
    }

    if (session.status === 'finished') {
      return res.status(409).json({ success: false, message: 'Interview session has already been finished.' });
    }

    const isTerminated = session.status === 'terminated';
    const transcript = Array.isArray(session.transcript) ? session.transcript : [];

    if (transcript.length === 0 && !isTerminated) {
      return res.status(400).json({ success: false, message: 'No interview transcript recorded for this session.' });
    }

    const evaluation = await gradeInterviewTranscript(session.role, transcript, { isTerminated });

    const persistedTranscript = transcript.map((item) => ({
      sender: item.sender === 'bot' ? 'bot' : 'user',
      text: item.text
    }));

    const newInterview = await Interview.create({
      user: req.user._id,
      session: session._id,
      mockId: session._id.toString(),
      role: session.role || 'General Software Engineer',
      score: evaluation.score,
      feedback: evaluation.feedback,
      strengths: evaluation.strengths || [],
      improvements: evaluation.improvements || [],
      rubricBreakdown: evaluation.rubricBreakdown,
      questionCount: Math.floor(persistedTranscript.length / 2),
      transcript: persistedTranscript
    });

    session.status = 'finished';
    await session.save();

    return res.status(201).json({
      success: true,
      data: newInterview
    });
  } catch (error) {
    console.error('Finish Interview Error:', error);
    if (error instanceof AIUnavailableError || error?.statusCode === 503) {
      return res.status(503).json({
        success: false,
        message: error.message || 'AI grading service is temporarily unavailable. Please try again shortly.'
      });
    }
    return res.status(500).json({ success: false, message: 'Server error saving the interview run.' });
  }
};

// @desc    Get user's past interviews (paginated, omitting full transcript)
// @route   GET /api/interview/history
// @access  Private
exports.getHistory = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(20, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const skip = (page - 1) * limit;

    const [interviews, total] = await Promise.all([
      Interview.find({ user: req.user._id })
        .select('-transcript')
        .sort('-createdAt')
        .skip(skip)
        .limit(limit),
      Interview.countDocuments({ user: req.user._id })
    ]);

    return res.status(200).json({
      success: true,
      data: interviews,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('History Fetch Error:', error);
    return res.status(500).json({ success: false, message: 'Server error fetching your history.' });
  }
};

// @desc    Get single interview detail including full transcript
// @route   GET /api/interview/:id
// @access  Private
exports.getInterviewById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid interview ID.' });
    }

    const interview = await Interview.findById(id);
    if (!interview) {
      return res.status(404).json({ success: false, message: 'Interview not found.' });
    }

    if (interview.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized to access this interview.' });
    }

    return res.status(200).json({
      success: true,
      data: interview
    });
  } catch (error) {
    console.error('Interview Detail Fetch Error:', error);
    return res.status(500).json({ success: false, message: 'Server error fetching interview details.' });
  }
};
