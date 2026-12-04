require('dotenv').config();
const http = require('http');
const connectDB = require('./config/db');
const { validateEnv } = require('./config/env');
const { createApp } = require('./app');
const { initSocket } = require('./services/socketService');

// Fail fast at startup if required environment variables are missing
validateEnv();

// Connect Database
connectDB();

const app = createApp();
const server = http.createServer(app);

// Init WebSockets
initSocket(server);

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => console.log(`Server started on port ${PORT}`));
