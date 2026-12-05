
  <div align="center">
<img src="frontend/public/favicon.svg" width="90" alt="PrepForge"/>
 <h2>PrepForge</h2>
 
### *Forge your prep — a real-time AI interviewer with an ATS resume studio built in*
 
**Talk it through. Code it live. Get scored. Ship a sharper resume.**
 
[![React](https://img.shields.io/badge/React-18-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev)
[![Vite](https://img.shields.io/badge/Vite-8-646CFF?style=for-the-badge&logo=vite&logoColor=white)](https://vite.dev)
[![Tailwind](https://img.shields.io/badge/Tailwind_CSS-v4-38B2AC?style=for-the-badge&logo=tailwindcss&logoColor=white)](https://tailwindcss.com)
[![Node.js](https://img.shields.io/badge/Node.js-Express-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Socket.io](https://img.shields.io/badge/Realtime-Socket.io-010101?style=for-the-badge&logo=socketdotio&logoColor=white)](https://socket.io)
[![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose-47A248?style=for-the-badge&logo=mongodb&logoColor=white)](https://www.mongodb.com)
[![Gemini](https://img.shields.io/badge/AI-Google_Gemini-FF9800?style=for-the-badge&logo=google&logoColor=white)](https://aistudio.google.com)
[![JWT](https://img.shields.io/badge/Auth-JWT-000000?style=for-the-badge&logo=jsonwebtokens&logoColor=white)](https://jwt.io)
 
**🌐 Live demo:** [prepforge-ai-seven.vercel.app](https://prepforge-ai-seven.vercel.app)
 
**status:** `v1.0` — working core, active roadmap ↓
 
</div>
---
 
## 📌 What is PrepForge?
 
**PrepForge** is a full-stack, **AI-powered interview preparation platform**. It puts two things job seekers usually juggle separately into one app:
 
1. **A real-time AI technical interviewer** — it chats with you over WebSockets, reads your resume context, asks CS-core and DSA questions, reviews the code you submit from a live editor, and ends with a scored rubric.
2. **An ATS Resume Studio** — upload a resume, paste a job description, and get a gap analysis, a full AI-tailored rewrite, a live editor, an instant re-score, and a PDF export.
> **The problem it solves:** candidates practise DSA in one place, never rehearse CS fundamentals or resume walk-throughs, and tweak resumes blindly hoping an ATS approves. PrepForge closes the loop — *practise → get structured feedback → fix the resume → repeat* — and stores every session so progress is something you can see, not guess.
 
---
 
## ✨ Feature Highlights
 
| | Feature | Where it lives |
|---|---|---|
| ⚡ | **Real-time interviewer** — Socket.io rooms per interview, live "bot is typing" state, instant replies | `services/socketService.js` |
| 🧠 | **Structured interview curriculum** — resume architecture → OS / DBMS / Networks → DSA & SQL, enforced by the system prompt | `services/geminiService.js` |
| 🚫 | **No-repeat questions** — full session history is fed back into every prompt, with an explicit rule never to re-ask a topic | `getInterviewBotResponse` |
| 💻 | **Live code review** — code is sent as `[CODE_SUBMISSION: <language>]`; the AI checks correctness, edge cases, and exact Time/Space complexity | `socketService.js`, `geminiService.js` |
| 🎙️ | **Voice mode** — spoken answers via Web Speech Recognition, replies via Text-to-Speech | `frontend/src/pages/Interview` |
| ✍️ | **Monaco editor** — syntax highlighting for JavaScript, Python, C++, Java, Go | `frontend/src/components` |
| 📝 | **Rubric scorecards** — overall score, written feedback, strengths, improvements, and 4-axis breakdown | `generateInterviewFeedback` |
| 📄 | **ATS diagnostics** — match score, missing keywords, actionable improvements against a target role | `generateATSIntel` |
| 🪄 | **Job-tailored resume rewrite** — structured JSON output (contact, summary, categorized skills, experience, projects, education, certifications) using the Google XYZ bullet formula | `generateTailoredResume` |
| 🔁 | **Live ATS re-scorer** — score recomputes from the edited resume data | `rescoreTailoredResume` |
| 🎨 | **Template switcher & PDF export** — *Clean Tech* / *Ivy Minimal*, exported via `html2canvas` + `jsPDF` or browser print | `frontend/src/pages/ResumeTailor` |
| 🛡️ | **Honest, resilient AI layer** — 5-model fallback chain with 30s deadline, `x-goog-api-key` header auth, `responseSchema` + `zod` validation, and explicit 503 / `bot_error` surfacing | `callGemini`, `callGeminiJson` |
| 🔐 | **Hardened JWT & socket auth** — fail-fast `JWT_SECRET`, bcrypt-hashed passwords, 7-day tokens, `express-validator`, rate limiting, and authenticated Socket.io rooms | `authController.js`, `authMiddleware.js`, `socketService.js` |
| 🗂️ | **Private PDF handling** — resumes are PDF-only (`application/pdf` + `%PDF` magic-byte check), capped at 5 MB, parsed in memory and never written to disk | `middlewares/pdfUpload.js`, `utils/pdfValidator.js` |
 
---
 
## 🔄 The Interview Lifecycle
 
```mermaid
sequenceDiagram
    participant C as Candidate (React)
    participant API as REST API
    participant S as Socket.io Server
    participant G as Gemini Service
    participant DB as MongoDB
 
    C->>API: POST /api/interview/upload-resume (PDF + role)
    API->>DB: create InterviewSession { user, role, resumeContext, expiresAt }
    API-->>C: { interviewId }
    C->>S: connect { auth: { token } } + join_interview { interviewId }
    S->>DB: verify session ownership
    C->>S: chat_message { interviewId, message, isCode, language }
    S-->>C: bot_typing { isTyping: true }
    S->>G: classifyCandidateMessage + getInterviewBotResponse (last 12 turns + summary)
    G-->>S: 2–4 sentence reply ending in a question (or bot_error if unavailable)
    S->>DB: persist transcript & strikes on InterviewSession
    S-->>C: bot_typing { isTyping: false }
    S-->>C: new_message { sender: "bot", text, isCodeReview, strikes }
    Note over C,S: repeat — topics rotate each turn
    C->>API: POST /api/interview/finish { interviewId }
    API->>DB: load transcript, role & status from InterviewSession
    API->>G: gradeInterviewTranscript(role, transcript)
    G-->>API: score · feedback · strengths · improvements · rubricBreakdown
    API->>DB: save Interview & mark InterviewSession finished
    API-->>C: saved interview
```
 
### 🎯 What the interviewer actually asks
 
| Turn | Focus | Examples |
|---|---|---|
| **1** | Resume & system architecture | project tradeoffs from your resume context |
| **2–3** | CS core fundamentals | OS (paging, deadlocks, scheduling), DBMS (B-Trees vs LSM, ACID, isolation levels), Networks (TCP vs UDP, TLS, DNS, L4 vs L7) |
| **4+** | DSA & SQL in the live editor | trees, graphs/topo-sort, DP, sliding window, binary search, monotonic stack, heaps, window-function SQL |
 
Code submissions get a verdict on correctness and edge cases, an exact Big-O statement, 2–3 sentences of feedback, then either an optimization challenge or a topic switch.
 
> **Resume context:** `POST /api/interview/upload-resume` parses the PDF in memory (verifying `%PDF` magic bytes), summarizes resumes over 6,000 characters in one Gemini call (or keeps shorter resumes intact), and stores the context server-side in `InterviewSession`.
 
---
 
## 📄 The Resume Studio Pipeline
 
```mermaid
flowchart LR
    A["Upload PDF<br/>or paste text"] --> B["pdf-parse + %PDF check<br/>(in memory)"]
    B -->|"POST /resume/intel + target role"| C["generateATSIntel<br/>score · missing keywords · fixes"]
    B -->|"POST /resume/rewrite + job description"| D["generateTailoredResume<br/>structured JSON"]
    D --> E["Live Editor<br/>add · edit · remove sections"]
    E -->|"POST /resume/rescore"| F["rescoreTailoredResume<br/>updated match score + gaps"]
    F --> E
    E --> G(["📥 PDF export<br/>Clean Tech · Ivy Minimal"])
```
 
The tailored output is **structured JSON**, not a blob of text — that's what lets the editor render each section, the re-scorer audit the edited data, and the templates restyle the same content instantly.
 
---
 
## 🏗️ Architecture
 
```mermaid
flowchart TB
    subgraph client["🖥️ Frontend — React 19 + Vite + Tailwind v4"]
        UI["Dashboard · InterviewRoom · ResumeTailor<br/>Login · Register · Monaco Editor"]
    end
    subgraph server["🟢 Backend — Node.js + Express (single HTTP server)"]
        MW["helmet · cors (CLIENT_ORIGIN) · rate-limit · morgan"]
        REST["REST routes<br/>/api/auth · /api/interview · /api/resume"]
        WS["Socket.io (JWT auth)<br/>join_interview · chat_message · new_message · bot_error"]
        SVC["geminiService<br/>bot · conduct classifier · feedback · ATS · tailor · rescore"]
    end
    DB[("🍃 MongoDB<br/>User · InterviewSession (TTL) · Interview")]
    AI{{"✨ Gemini REST API<br/>x-goog-api-key + responseSchema + Zod"}}
    UI -->|"HTTPS + Bearer JWT"| MW --> REST --> SVC
    UI <-->|"WebSocket + auth.token"| WS --> SVC
    WS --> DB
    SVC --> AI
    REST --> DB
```
 
**Why both REST and WebSockets?** Account, history, and resume operations are request/response — REST fits. The interview is a live conversation with typing indicators and instant turn-taking — that's what Socket.io is for. Both share one `http.Server`.
 
---
 
## 🛡️ Security & Reliability
 
- **Fail-fast secrets & JWT hardening:** `JWT_SECRET` is required at startup (no hardcoded fallback). Tokens default to `7d` expiry (`JWT_EXPIRE` override). `authMiddleware` returns `401` if the user no longer exists.
- **Input validation & rate limiting:** `express-validator` enforces string types and field constraints on `/api/auth/register` (`password` min 8) and `/api/auth/login` (non-empty `password` up to 128 chars to support legacy accounts, while rejecting NoSQL operator objects like `{"$ne": null}` with `400`). `express-rate-limit` uses separate IP-keyed limiters (`10` req / 15 min): `loginLimiter` sets `skipSuccessfulRequests: true` (so shared IPs are only locked out by failed attempts), while `registerLimiter` counts all requests. AI endpoints apply a per-user `aiLimiter` (`30` req / 15 min, keyed by `req.user.id`) only on Gemini-calling routes (`POST /api/interview/upload-resume`, `POST /api/interview/finish`, `POST /api/resume/*`); `GET /api/interview/history`, `GET /api/interview/stats`, and `GET /api/interview/:id` are not AI-rate-limited. Configure `TRUST_PROXY_HOPS` (e.g. `1` on Render/Railway/Heroku) so client IPs resolve accurately behind reverse proxies.
- **Generic 5xx responses:** Unhandled `>= 500` errors log server-side and return a generic `'Server error'` without leaking internal messages.
- **Restricted CORS:** HTTP CORS and Socket.io CORS allow only origins listed in `CLIENT_ORIGIN` (comma-separated).
- **Atomic server-side interview state:** `InterviewSession` stores resume context, transcript, status (`active` | `grading` | `finished` | `terminated`), `previousStatus`, `gradingStartedAt`, covered-topics memory (40-line cap extracting the actual interviewer question), and consecutive conduct strikes in MongoDB with a 24h TTL index. `/api/interview/finish` accepts only `{ interviewId }`, blocks if a live chat reply is in flight (`sessionLocks`, `409`), atomically claims `grading` status (reclaiming stale `'grading'` sessions older than `GRADING_STALE_MS`, default `120000` ms, and rolling back on failure), enforces ownership (`403`), and enforces a unique sparse index on `Interview.session`.
- **Authenticated WebSockets & concurrency guards:** `io.use` verifies `socket.handshake.auth.token`; `join_interview` checks session ownership; `chat_message` enforces room membership, active status, a per-session in-flight lock, a 4,000-char limit, a ~1s per-socket throttle, a **40 user-turn cap per session**, and a **30 messages per 5 minutes per-user** rolling limit across all sockets. Transcript updates are atomic (`$push` / `$set`).
- **Honest AI layer:** Gemini calls authenticate via `x-goog-api-key` headers, share a 30s deadline with 429/5xx backoff across configurable `GEMINI_MODELS` (logging 404 warnings for retired models), enforce `responseSchema` + `zod` validation (retrying once on invalid JSON), and surface failures honestly (`503` on REST without writing to DB; `bot_error` on Socket.io) instead of returning fabricated fallback scores or questions.
- **Prompt-injection & upload defense:** Untrusted inputs (resume, JD, transcript) are isolated inside `<UNTRUSTED_*>` blocks with anti-injection instructions. Uploaded PDFs are verified against `%PDF` magic bytes in addition to `application/pdf` mimetype.
- **Fair conduct detection:** Non-code messages run `classifyCandidateMessage` in parallel with reply generation (`Promise.all`), treating clarifying questions as on-topic and failing open (`onTopic: true`) on classifier error. Warnings trigger at 2 consecutive off-topic turns, and termination occurs only after 4 consecutive clear off-topic turns.
 
---
 
## 📡 API Reference
 
### REST
 
| Method | Endpoint | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/auth/register` | 🌐 public | create a candidate account (`name` 2–60 chars, valid `email`, `password` 8–128) |
| `POST` | `/api/auth/login` | 🌐 public | authenticate → 7d JWT (`password` 1–128) |
| `GET` | `/api/auth/me` | 🔒 JWT | current logged-in user |
| `POST` | `/api/interview/upload-resume` | 🔒 JWT | multipart `resume` (PDF ≤ 5 MB) + `role` → `{ interviewId }` |
| `POST` | `/api/interview/finish` | 🔒 JWT | `{ interviewId }` → atomically claims session, grades server-side transcript, saves `Interview`, marks session finished |
| `GET` | `/api/interview/history` | 🔒 JWT | paginated past interviews (`?page=1&limit=10`, `limit <= 20`), omitting full `transcript` |
| `GET` | `/api/interview/stats` | 🔒 JWT | aggregated user stats `{ total, averageScore, bestScore }` across all interviews |
| `GET` | `/api/interview/:id` | 🔒 JWT | single interview detail including full `transcript` (owner only) |
| `POST` | `/api/resume/intel` | 🔒 JWT | multipart `resume` (PDF) + `role` → ATS score, missing keywords, improvements |
| `POST` | `/api/resume/rewrite` | 🔒 JWT | `jobDescription` + resume PDF *or* `rawResumeText` → tailored structured resume |
| `POST` | `/api/resume/rescore` | 🔒 JWT | JSON `{ resumeData, jobDescription }` → updated match score and gaps |
 
### WebSocket events
 
| Direction | Event | Payload |
|---|---|---|
| handshake | `auth` | `{ token }` — verified by `io.use` middleware |
| client → server | `join_interview` | `{ interviewId }` — verifies session ownership and joins room |
| client → server | `chat_message` | `{ interviewId, message, isCode, language }` (max 4000 chars, ~1 msg/s, 30 msgs / 5 min per user, max 40 user turns) |
| server → client | `bot_typing` | `{ isTyping: boolean }` |
| server → client | `new_message` | `{ sender: "bot", text, isCodeReview, strikes }` |
| server → client | `conduct_warning` | `{ strikes, maxStrikes, reason }` |
| server → client | `interview_terminated` | `{ reason, score, finalMessage, strikes }` |
| server → client | `bot_error` | `{ message, retryable }` |
 
---
 
## 🚀 Getting Started
 
### Prerequisites
- **Node.js 20+** (uses built-in `fetch` and `node --test`)
- **MongoDB** — local, Docker Compose, or [Atlas](https://www.mongodb.com/atlas)
- A **[Google Gemini API key](https://aistudio.google.com/)**

### 1 · Clone
 
```bash
git clone https://github.com/kotawalataha52/PrepForge.git
cd PrepForge
```
 
### 2 · Configure & run the backend
 
```bash
cd backend
npm install
```
 
Create `backend/.env`:
 
```env
PORT=5000
MONGO_URI=mongodb://localhost:27017/prepforge
JWT_SECRET=<required-strong-secret-at-least-32-chars>
JWT_EXPIRE=7d                                  # optional, defaults to 7d
CLIENT_ORIGIN=http://localhost:5173            # optional comma-separated CORS allowlist
TRUST_PROXY_HOPS=0                             # set to 1 on Render / Railway / Heroku / nginx
GRADING_STALE_MS=120000                        # optional ms before stale 'grading' sessions can be reclaimed
GEMINI_API_KEY=<your-gemini-api-key>
GEMINI_MODELS=gemini-flash-lite-latest,gemini-2.5-flash-lite,gemini-2.5-flash,gemini-2.0-flash-lite,gemini-2.0-flash  # optional comma-separated override
```

> **Docker Compose (non-dev):** Set `MONGO_INITDB_ROOT_USERNAME` and `MONGO_INITDB_ROOT_PASSWORD` in your environment before running `docker compose up`; the dev default in `docker-compose.yml` is only for local development.
 
```bash
npm run dev      # nodemon
# or
npm start
```
 
API + WebSocket server: **http://localhost:5000** — `GET /` returns `PrepForge API Running`, `GET /health` returns `{ "status": "ok" }`.

### 3 · Run tests & linters

```bash
# Backend lint & tests (uses in-memory MongoDB + mocked Gemini responses)
cd backend
npm run lint
npm test

# Frontend lint, tests (Vitest + React Testing Library) & build check
cd ../frontend
npm run lint
npm test
npm run build
```
 
### 4 · Run the frontend
 
```bash
cd frontend
npm install
npm run dev
```
 
Open **http://localhost:5173**.
 
### 5 · Try the full loop 🎮
1. **Register** and log in
2. Start an **Interview** — upload your resume PDF, pick a target role, answer the opening question, then a CS-core one
3. When the DSA problem arrives, solve it in the **Monaco editor** and submit — watch for the complexity review
4. **Finish** and read your scorecard; check history on the **Dashboard**
5. Open **Resume Tailor** → upload your PDF → paste a job description
6. Run the **AI rewrite**, edit bullets live, and watch the ATS score update
7. Choose a template → **Export PDF** 📥
---
 
## 📂 Project Structure
 
```
PrepForge/
├── backend/                          # Node.js · Express · Socket.io · MongoDB
│   ├── config/                       # db.js, env.js (JWT_SECRET + CLIENT_ORIGIN)
│   ├── controllers/                  # Auth, Interview, Resume
│   ├── middlewares/                  # authMiddleware, pdfUpload
│   ├── models/                       # User, Interview, InterviewSession (TTL)
│   ├── routes/                       # authRoutes, interviewRoutes, resumeRoutes
│   ├── services/
│   │   ├── geminiService.js          # callGemini, callGeminiJson (Zod), conduct classifier
│   │   └── socketService.js          # JWT Socket.io auth + DB-backed session state
│   ├── tests/                        # node --test suite (Phases 1–6)
│   ├── utils/                        # pdfValidator.js (%PDF magic-byte check)
│   ├── app.js                        # Express app factory (CORS, helmet, rate-limit)
│   └── server.js                     # Startup bootstrap
└── frontend/                         # React 19 + Vite 8 + Tailwind v4
    ├── public/                       # favicon, logo
    └── src/
        ├── components/               # Logo, Navbar, Sidebar, Modals, Monaco wrapper
        ├── context/                  # AuthContext, SocketContext (auth.token), ThemeContext
        ├── pages/                    # Dashboard, InterviewRoom, ResumeIntel, ResumeTailor
        ├── utils/                    # Axios client
        ├── App.jsx                   # routing + protected layout
        └── main.jsx
```
 
---
 
## 🗄️ Data Model
 
| Collection | Fields | Notes |
|---|---|---|
| `users` | `name`, `email`, `password`, `createdAt` | `email` UNIQUE + format-validated; `password` min 8 chars, bcrypt-hashed (10 salt rounds) in a `pre('save')` hook, `select: false`; `matchPassword()` instance method |
| `interviewsessions` | `user` → User, `role`, `resumeContext`, `status`, `transcript[]`, `summary`, `strikes`, `startedAt`, `expiresAt` | Server-side active interview state; `expiresAt` has a MongoDB TTL index (`expireAfterSeconds: 0`) |
| `interviews` | `user` → User, `session` → InterviewSession, `role`, `score`, `feedback`, `strengths[]`, `improvements[]`, `rubricBreakdown`, `questionCount`, `transcript[]`, timestamps | Graded interview results; `GET /api/interview/history` omits `transcript`, `GET /api/interview/:id` returns full detail |
 
> Resume PDFs are processed in memory and never written to disk.
---
 
## 🧪 Engineering Notes
 
- **Why call Gemini over plain REST?** One `fetch` wrapper means no SDK lock-in, full control of timeouts via `AbortController`, and a clean place to add the model fallback chain.
- **Why a fallback chain instead of one model?** Free-tier models rate-limit and time out unpredictably. Trying the next model turns a failed request into a slightly slower success.
- **Why feed the whole history back each turn?** Gemini calls are stateless. Replaying the transcript is what makes "never repeat a topic" enforceable and lets the interviewer reference earlier answers.
- **Why JSON mode + a fence-stripper?** Scorecards and resumes are consumed by code, not read by humans — a response that isn't parseable JSON is a bug, so the layer defends against it twice.
- **Why structured resume JSON?** One source of truth drives the editor, the re-scorer, both templates, and the PDF — edit once, everything updates.
---
 

## 🛠️ Tech Stack
 
| Layer | Technology |
|---|---|
| Frontend | React 18, Vite 8, Tailwind CSS v4, Framer Motion, Monaco Editor, Lucide React |
| Realtime | Socket.io |
| Backend | Node.js, Express, Multer, `pdf-parse`, `bcrypt`, `jsonwebtoken`, `helmet`, `cors`, `morgan` |
| Database | MongoDB + Mongoose |
| AI | Google Gemini via REST (`generateContent`, JSON mode, multi-model fallback) |
| PDF | `jsPDF`, `html2canvas` |
| Deployment | Vercel (frontend) |
 
---
 
## 👤 Author
 
**Taha Kotawala** — built end-to-end, from the real-time AI interviewer to the resume studio.
 
<div align="center">
⭐ *If a WebSocket AI interviewer, a resilient multi-model AI layer, and a live ATS resume studio in one codebase sounds useful, star the repo.*
 
</div>
