# AUREL — Organize. Visualize. Advance.

AUREL is a collaborative project management tool for organizing team projects, tracking tasks, and keeping project conversations and updates together. It provides a shared project board with membership controls, task assignments, comments, notifications, and a personalized overview.

This repository contains a browser-based frontend, an Express API, and a PostgreSQL schema. Live deployment endpoints are documented in the Deployment section below.

## Features

- **Accounts:** register, sign in, sign out, and resume a session through a signed, HTTP-only JWT cookie. Passwords are hashed with bcrypt.
- **Overview:** see project and task totals, progress counts, recent projects, tasks assigned to you, and recent comments or task updates. Dashboard values come from the authenticated user's projects.
- **Projects and membership:** create and edit projects, view project boards, add registered users by email, and remove members. Project owners and admins manage membership; only owners can delete a project.
- **Tasks:** create, edit, and delete tasks; set status, priority, assignee, and due date; filter a project board by status, priority, and assignee.
- **Comments:** read and post comments on tasks. Users may edit or delete their own comments; project owners and admins can moderate comments.
- **Notifications:** view personal notifications and mark them read individually or all at once.
- **Real-time events:** Socket.IO supports personal notification events and task/comment updates. Socket authentication uses the session JWT, and project-room joins check project membership.
- **Workspace search:** search project names and tasks assigned to you from the overview header.
- **Responsive interface:** the same frontend adapts for desktop and smaller viewports.

There is no email invitation service, password-reset flow, or third-party account/data integration configured in this repository. Adding a member requires that person to have registered first.

## Technology

- Frontend: HTML, CSS, and browser JavaScript (no frontend framework or build step).
- Backend: Node.js, Express 5, PostgreSQL via `pg`, bcryptjs, JSON Web Tokens, and Socket.IO.
- Security middleware: Helmet, CORS allowlisting, and rate limiting for registration and login.
- Tests: Node.js built-in test runner and Supertest.

## Project structure

```text
AUREL/
├── backend/
│   ├── migrations/001_initial.sql  # PostgreSQL tables, constraints, and indexes
│   ├── src/config.js               # Cookie, CORS origin, and proxy configuration
│   ├── src/server.js               # REST API, authentication, and Socket.IO
│   ├── src/migrate.js              # Versioned, repeat-safe migration runner
│   ├── tests/app.test.js             # API, config, and mocked notification tests
│   ├── tests/notifications.transaction.test.js # Isolated PostgreSQL & Socket.IO E2E test
│   ├── .env.example                 # Local configuration template (no real credentials)
│   └── package.json
├── frontend/
│   ├── assets/images/               # Supplied and cropped AUREL logo artwork
│   ├── css/app.css                  # Application and responsive styles
│   ├── js/app.js                    # Frontend behavior and API calls
│   ├── js/config.js                 # Frontend API base URL
│   └── index.html
├── screenshots/                     # Application screenshots for submission
├── package.json                    # Convenience scripts for Windows
├── render.yaml                     # Render backend service configuration
└── vercel.json                     # Vercel URL and response-header settings
```

## Prerequisites

- Node.js 20 or newer and npm.
- PostgreSQL 14 or newer, running locally or reachable from your computer.
- A database named `aurel` (or another name reflected in `DATABASE_URL`).
- A static HTTP server for the frontend. The provided `frontend` npm script uses `http-server` through `npx`.

Do not open `frontend/index.html` with a `file://` URL. Serve it over HTTP so browser requests and authentication cookies work as expected.

## Local setup (Windows PowerShell)

Run these commands from the project root, `C:\Users\aaron\Desktop\AUREL`, unless a step says otherwise.

1. Install backend dependencies:

   ```powershell
   npm.cmd ci --prefix backend
   ```

2. Create a local environment file from the example:

   ```powershell
   Copy-Item backend\.env.example backend\.env
   ```

   Edit `backend\.env` locally. Set `DATABASE_URL` to your PostgreSQL connection string and replace `JWT_SECRET` with a randomly generated value of at least 32 characters. Keep this file private; do not paste it into a submission or commit it.

3. Create the database if it does not already exist. For example, from `psql` as a PostgreSQL administrator:

   ```sql
   CREATE DATABASE aurel;
   ```

   If using a different database name or host, update `DATABASE_URL` accordingly.

4. Apply the schema migrations:

   ```powershell
   npm.cmd run migrate --prefix backend
   ```

   The migration runner records applied migration filenames in `schema_migrations` and skips them on later runs. It does not reset the database. Review the target connection before migrating any shared or production database.

5. Start the API in one terminal:

   ```powershell
   npm.cmd run dev --prefix backend
   ```

   The API listens on `http://localhost:5000` by default. Its database health check is `http://localhost:5000/api/health`; a healthy response is `{"ok":true}`.

6. Start the frontend in a second terminal from the project root:

   ```powershell
   npm.cmd run frontend
   ```

   If `npx` asks to obtain `http-server`, allow or install it with `npm install --global http-server`, then run the frontend script again. The frontend is served at `http://localhost:5500` by default.

7. Open **exactly** `http://localhost:5500` in your browser and register or sign in. The API's default CORS allowlist is also `http://localhost:5500`; using a different host or port requires updating `CLIENT_URL` in `backend\.env` and restarting the API.

To stop either development server, focus its terminal and press **Ctrl+C**.

## Environment configuration

`backend/.env.example` lists the supported backend variables:

| Variable | Purpose | Local example/default |
| --- | --- | --- |
| `NODE_ENV` | Runtime environment | `development` |
| `PORT` | API listening port | `5000` |
| `DATABASE_URL` | PostgreSQL connection URL | `postgresql://USER:PASSWORD@localhost:5432/aurel` |
| `DATABASE_SSL` | Enable PostgreSQL TLS when set to `true` | `false` |
| `JWT_SECRET` | Secret used to sign session JWTs; use a random value with 32+ characters | Set privately; do not reuse the example value |
| `CLIENT_URL` | Allowed frontend origin or comma-separated origins | `http://localhost:5500` |
| `COOKIE_SECURE` | Require HTTPS for the authentication cookie | `false` locally; `true` over HTTPS |
| `COOKIE_SAME_SITE` | Cookie SameSite policy | `lax` locally; cross-site hosting may require `none` with `COOKIE_SECURE=true` |

`frontend/js/config.js` is currently configured for the deployed Render backend (`https://aurel-backend-qdln.onrender.com/api`). Before using the local application, temporarily change the assignment in that file to `window.AUREL_API_URL = 'http://localhost:5000/api'`. Do not commit the local override. Never put database credentials or `JWT_SECRET` in frontend files.

The root `.gitignore` excludes `.env` files and `node_modules`. Keep the real `backend/.env` out of screenshots, source control, and shared submission archives; use `.env.example` as the safe configuration reference.

## Run and test

From the project root in PowerShell:

```powershell
# Start the API with automatic restart on file changes
npm.cmd run dev --prefix backend

# Or start the API without watch mode
npm.cmd start --prefix backend

# Run the backend test suite
npm.cmd test --prefix backend

# Root convenience test script
npm.cmd test

# Check JavaScript syntax
node --check frontend\js\app.js
node --check frontend\js\config.js
node --check backend\src\server.js
node --check backend\src\migrate.js
```

The backend test suite (`node --test`) contains 15 tests:
- 14 tests in `backend/tests/app.test.js` covering health reporting, protected-route authentication, invalid registration/login input, task-route authentication, CORS origin restriction, cookie/SameSite/proxy config, and mocked notification workflows.
- 1 isolated PostgreSQL end-to-end test in `backend/tests/notifications.transaction.test.js` (enabled when `AUREL_TEST_DATABASE_URL` points to a disposable loopback database matching `/aurel_notifications_e2e_test_<8 hex chars>`) covering authentication cookies, project/task/comment permissions, transaction rollbacks on notification insert failures, recipient isolation, read state, member removal cleanup, and Socket.IO room/event delivery.

Never point `AUREL_TEST_DATABASE_URL` at a shared or production database.

## Database

The initial migration defines users, projects, project membership, tasks, comments, and notifications, including foreign keys, uniqueness and status/role checks, cascade behavior, and supporting indexes. Migrations are applied in filename order and tracked in `schema_migrations`. Running the migration command again skips already recorded files; no setup instruction in this README deletes or resets database data.

## Deployment

- **Production frontend (Vercel):** https://aurel-frontend-xi.vercel.app/ (serves the `frontend` directory)
- **Production backend (Render):** https://aurel-backend-qdln.onrender.com (serves the `backend` directory)
- **Health endpoint:** https://aurel-backend-qdln.onrender.com/api/health
- **GitHub repository:** https://github.com/abisheknaaron-hash/AUREL-CodeAlpha.git

Configuration files:

- `render.yaml` configures the Render Node web service for the backend (`rootDir: backend`), sets `/api/health` as the health check, sets `CLIENT_URL` to `https://aurel-frontend-xi.vercel.app`, and enables secure `SameSite=None` cookies for cross-origin HTTPS requests.
- `vercel.json` configures clean URLs and security response headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`).
- `frontend/js/config.js` points to `https://aurel-backend-qdln.onrender.com/api`.

Always store `DATABASE_URL`, `JWT_SECRET`, and other secrets in the hosting provider's environment settings—never in repository files.

## CodeAlpha submission screenshots

The repository includes the following screenshots in `screenshots/`:

- `screenshots/01-login.png` — Sign-in screen with AUREL branding
- `screenshots/02-overview.png` — Personalized workspace overview dashboard
- `screenshots/03-projects.png` — Projects listing view
- `screenshots/04-task-board.png` — Project Kanban task board
- `screenshots/05-task-details.png` — Task details modal and comment conversation
- `screenshots/06-notifications.png` — Notifications view

If you recapture screenshots, use a demonstration account and non-sensitive sample data, and keep browser developer tools, credentials, `.env` files, and personal data out of the images.
