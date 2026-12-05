const mongoose = require('mongoose');

const { Schema } = mongoose;

const SessionMessageSchema = new Schema({
  sender: {
    type: String,
    enum: ['user', 'bot'],
    required: true
  },
  text: {
    type: String,
    required: true
  },
  isCode: {
    type: Boolean,
    default: false
  },
  language: {
    type: String
  }
}, { _id: false, timestamps: true });

const InterviewSessionSchema = new Schema({
  user: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  role: {
    type: String,
    required: true,
    trim: true
  },
  resumeContext: {
    type: String,
    required: true
  },
  status: {
    type: String,
    enum: ['active', 'grading', 'finished', 'terminated'],
    default: 'active'
  },
  previousStatus: {
    type: String,
    enum: ['active', 'terminated']
  },
  gradingStartedAt: {
    type: Date
  },
  transcript: {
    type: [SessionMessageSchema],
    default: []
  },
  summary: {
    type: String,
    default: ''
  },
  strikes: {
    type: Number,
    default: 0
  },
  startedAt: {
    type: Date,
    default: Date.now
  },
  expiresAt: {
    type: Date,
    default: () => new Date(Date.now() + 24 * 60 * 60 * 1000)
  }
});

// TTL index: MongoDB automatically deletes expired sessions when expiresAt is reached
InterviewSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('InterviewSession', InterviewSessionSchema);
