# AUREL — Organize. Visualize. Advance.

AUREL is a collaborative project management tool for organizing team projects, tracking tasks, and keeping project conversations and updates together. It provides a shared project board with membership controls, task assignments, comments, notifications, and a personalized overview.

This repository contains a browser-based frontend, an Express API, and a PostgreSQL schema. No hosted deployment is documented as live or verified.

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
│   ├── src/server.js               # REST API, authentication, and Socket.IO
│   ├── src/migrate.js              # Versioned, repeat-safe migration runner
│   ├── tests/app.test.js             # API and validation tests
│   ├── .env.example                 # Local configuration template (no real credentials)
│   └── package.json
├── frontend/
│   ├── assets/images/               # Supplied and cropped AUREL logo artwork
│   ├── css/app.css                  # Application and responsive styles
│   ├── js/app.js                    # Frontend behavior and API calls
│   ├── js/config.js                 # Frontend API base URL
│   └── index.html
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

The frontend API base defaults to `http://localhost:5000/api` in `frontend/js/config.js`. For another API URL, define `window.AUREL_API_URL` before `config.js` runs and point it to the API origin plus `/api`. Never put database credentials or `JWT_SECRET` in frontend files.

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

The current automated tests cover database health reporting, protected-route authentication, invalid registration/login input, task-route authentication, and rejection of unlisted browser origins. They do not provide full browser end-to-end coverage or exercise project/task persistence against a dedicated integration-test database. Run the app against a configured local PostgreSQL database to check those flows.

## Database

The initial migration defines users, projects, project membership, tasks, comments, and notifications, including foreign keys, uniqueness and status/role checks, cascade behavior, and supporting indexes. Migrations are applied in filename order and tracked in `schema_migrations`. Running the migration command again skips already recorded files; no setup instruction in this README deletes or resets database data.

## Deployment status and configuration

Deployment has **not** been performed or verified as live.

- `render.yaml` describes a Render Node web service for the backend. It configures `/api/health` as the health check, expects `DATABASE_URL` to be supplied, and sets the allowed frontend origin to `https://aurel-frontend-xi.vercel.app`. It enables secure cookies and `SameSite=None` for the production service. Editing this file does not update an already-running Render service until its configuration is applied there.
- `vercel.json` sets clean URL options and security response headers. It does not itself configure a build or the frontend output directory.
- `frontend/js/config.js` currently defaults to the local API URL. A hosted frontend must be configured to call the deployed API; set the exact frontend origin in the API's `CLIENT_URL` allowlist and configure PostgreSQL/TLS and cookie behavior for the selected hosts.

Before deploying, verify the frontend output directory and API URL in the hosting settings, configure secrets in the hosting provider (not in repository files), run migrations against the intended database, and test login, cookies, CORS, and database-backed project flows over HTTPS. No production URL is claimed here.

## CodeAlpha submission screenshots

Capture screenshots from the running local application after starting the frontend and API. Use real project data created in the app; do not edit counts or insert mock statistics just for screenshots. Use a demonstration account and non-sensitive names/text. Keep browser developer tools, personal notifications, credentials, `.env` files, and unrelated desktop content out of the images.

On Windows, press **Win+Shift+S** to open Snipping Tool, select the application area, and save clear PNG images in a separate submission folder. Use a consistent browser zoom and window size. Refresh after changing viewport size so the layout is fully rendered.

Suggested checklist:

- [ ] **Sign in:** show the AUREL branding and login form without entering or displaying credentials.
- [ ] **Registration:** show the registration state and branding without personal information.
- [ ] **Overview:** show the personalized welcome and real summary cards, recent projects, assigned tasks, and recent activity. If the demo account has no data, capture the genuine empty state instead.
- [ ] **Project board:** show a project name, board columns, and task cards using demonstration data.
- [ ] **Task details:** show a task with status/priority and its comment thread, using non-sensitive sample text entered through the app.
- [ ] **Notifications:** show the notifications view with only demonstration activity.
- [ ] **Responsive layout:** capture the overview or sign-in page at a phone-width viewport and confirm text and controls remain visible.

Review each image before submission to ensure it is legible, does not expose secrets or real user data, and accurately represents the running application.
