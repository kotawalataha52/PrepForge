function validateEnv() {
  if (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim()) {
    throw new Error('FATAL: JWT_SECRET environment variable is required');
  }
}

function getJwtSecret() {
  validateEnv();
  return process.env.JWT_SECRET;
}

function getAllowedOrigins() {
  const raw = process.env.CLIENT_ORIGIN;
  if (!raw || !raw.trim()) {
    return ['http://localhost:5173', 'http://localhost:3000'];
  }
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

module.exports = {
  validateEnv,
  getJwtSecret,
  getAllowedOrigins
};
