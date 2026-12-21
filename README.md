# AI-First Personal Expense Tracker

Mobile-first personal finance app with an **AI assistant** that can add, find, change and delete
expenses and answer spending questions through approved backend tools. It contains Module 1 (users and
accounts), Module 2 (financial ledger) and the Ask AI assistant (MVP).

| Part | Tech (chosen by the project owner) | Folder |
|---|---|---|
| Backend API | Python 3.12, FastAPI, Pydantic v2, PyMongo | `backend/` |
| Database | MongoDB Atlas (replica set; multi-document ACID transactions) | — |
| Mobile (Android + iOS) | React Native + Expo (TypeScript) | `mobile/` |
| Website | React + Vite (TypeScript) | `web/` |
| AI model | NVIDIA NIM (OpenAI-compatible API), default `qwen/qwen4-35b-a3b` | `backend/app/ai/` |

Both platforms use the same API, the same auth, and the same ledger. All money rules live in the backend.

```
Android / iOS app ──HTTPS──▶ FastAPI backend ──▶ MongoDB Atlas (ledger = source of truth)
   Ask AI tab ──────────────▶  /ai/chat ─▶ orchestrator ─▶ 5 validated tools ─▶ same ledger services
                                   └──────▶ NVIDIA NIM model (decides which tool; never touches the DB)
```

## Documentation
- [Architecture & decisions](docs/architecture.md)
- [Authentication, sessions, verification, recovery](docs/auth-and-sessions.md)
- [Data model: collections, constraints, indexes](docs/data-model.md)
- [Financial ledger: types, precision, transfers, refunds, recurring, duplicates, audit, accounting rules](docs/ledger.md)
- [API reference](docs/api.md) (live OpenAPI at `/api/v1/docs` outside production)
- [Security, authorization, privacy, export & deletion](docs/security-privacy.md)
- [Mobile app: architecture, offline sync, screens, Android/iOS](docs/mobile.md)
- [AI assistant: agent flow, tools, safety, model provider](docs/ai-assistant.md)
- [Demo script](docs/demo-script.md)
- [Deployment: backend on Render, Android APK with EAS](docs/deployment.md)
- [Testing](docs/testing.md)
- [Known limitations & open decisions](docs/limitations.md)

## Local setup

### 1. Database (MongoDB Atlas)
Create a free cluster at cloud.mongodb.com, a database user, and allow your IP under *Network Access*.
Atlas clusters are replica sets, which the ledger needs for transactions.

### 2. Backend
```powershell
cd backend
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
copy .env.example .env      # then set MONGODB_URI and NVIDIA_API_KEY (never commit .env)
.venv\Scripts\python -m app.cli migrate
.venv\Scripts\python -m uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```
Email is **off by default** (`EMAIL_BACKEND=disabled`): new accounts are verified at sign-up, people
sign in right after creating an account, and password reset by email is unavailable. To turn email
back on, set `EMAIL_BACKEND=smtp` with SMTP settings (or `dev_outbox` locally, which writes `.eml`
files to `backend/var/outbox/` instead of sending).

### Environment variables (`backend/.env`)
| Variable | Required | Purpose |
|---|---|---|
| `MONGODB_URI` | yes | Atlas connection string. Dev uses database `expense_tracker`; tests use `expense_tracker_test`, which they wipe. |
| `NVIDIA_API_KEY` | for Ask AI | Key from build.nvidia.com. Without it the chat answers `503 ai_unavailable`, and the rest of the app works. |
| `AI_MODEL` | no | NIM model id (default `qwen/qwen4-35b-a3b`) |

See `backend/.env.example` for the rest (token lifetimes, email backend, and so on).

### 3. Mobile
```powershell
cd mobile
npm install
$env:EXPO_PUBLIC_API_BASE_URL="http://10.0.2.2:8000"   # Android emulator; iOS simulator: http://localhost:8000
npx expo start
```

### 4. Website (`web/`, React + Vite + Tailwind + shadcn/ui + Framer Motion)
```powershell
cd web
npm install
npm run dev        # http://localhost:5173, talks to the live API on Render by default
```
Set `VITE_API_BASE_URL` (see `web/.env.example`) to use another backend. The backend only answers browsers
from origins listed in its `CORS_ALLOWED_ORIGINS`. `npm run build` writes the static site to `web/dist/`.

One app shell with Home, Activity, Ask AI, Reports, Budgets and Settings. Transaction details and the entry
form open as drawers (bottom sheets on phones) driven by the URL (`?txn=`, `?new=`, `?edit=`). The assistant
reads receipt photos and PDF invoices via `POST /ai/extract` (nothing is saved until you confirm) and takes
voice notes: the browser records audio, converts it to WAV and `POST /ai/transcribe` turns it into text
(works in Chrome, Safari incl. iPhone, Edge, Firefox and Android; needs https or localhost for the mic). UI components live in
`src/components/ui` (shadcn), app components in `src/components/app`, screens in `src/views`, and the pure
period/analytics maths (unit-tested) in `src/lib`.

### Tests
```powershell
cd backend; .venv\Scripts\python -m pytest            # unit tests run anywhere; the rest need MONGODB_URI
cd backend; $env:RUN_LIVE_AI="1"; .venv\Scripts\python -m pytest -m live_ai -s   # optional: demo script against the real model
cd mobile;  npx jest                                   # runs every test under both iOS and Android presets
cd web;     npm test                                   # money and form helpers shared with the app
```
See [docs/testing.md](docs/testing.md).

### Operator commands
```powershell
.venv\Scripts\python -m app.cli migrate              # apply schema migrations
.venv\Scripts\python -m app.cli post-due-recurring   # post due recurring entries (scheduler hook; not scheduled yet)
.venv\Scripts\python -m app.cli resume-deletions     # finish interrupted account deletions
```
