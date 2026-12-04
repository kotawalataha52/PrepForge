const mongoose = require('mongoose');

const Schema = mongoose.Schema;

// A schema to store an individual message in a chat securely
const MessageSchema = new Schema({
  sender: {
    type: String,
    enum: ['user', 'bot'],
    required: true
  },
  text: {
    type: String,
    required: true
  }
});

const InterviewSchema = new Schema({
  user: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  session: {
    type: Schema.Types.ObjectId,
    ref: 'InterviewSession'
  },
  // We can optionally store the mock ID generated
  mockId: {
    type: String
  },
  role: {
    type: String,
    default: 'Software Engineer' // Fallback
  },
  score: {
    type: Number,
    required: true
  },
  feedback: {
    type: String,
    required: true
  },
  strengths: {
    type: [String],
    default: []
  },
  improvements: {
    type: [String],
    default: []
  },
  rubricBreakdown: {
    technicalAccuracy: Number,
    problemSolving: Number,
    communication: Number,
    codeEfficiency: Number
  },
  questionCount: {
    type: Number,
    default: 0
  },
  transcript: [MessageSchema]
}, { timestamps: true });

InterviewSchema.index({ session: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('Interview', InterviewSchema);
