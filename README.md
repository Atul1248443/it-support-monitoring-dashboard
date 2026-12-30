# IT Support & System Monitoring Dashboard

A small full-stack web app for basic IT support work: it shows the health of the machine it runs on (CPU, RAM, disk), checks whether your services are reachable, and lets you log and track support incidents.

Built with **React, Node.js, Express and MongoDB**, and runnable with a single `docker compose up`.

> This is a learning/portfolio project. It is intentionally small. See [Limitations](#limitations) for what it does **not** do.

## Features

| Area | What it does |
|---|---|
| **System health** | Shows CPU, memory and disk usage of the host running the API, with a colour-coded bar (green < 75%, amber 75–89%, red ≥ 90%) and a short trend line of the last 10 minutes. |
| **Service health checks** | Add any `http://` or `https://` address. The server checks it every 30 seconds (and on demand with **Check now**) and records up/down, response time and uptime % over the last 50 checks. |
| **Incident management** | Log incidents with a title, severity (low / medium / high / critical), affected system and description. Move them through *open → investigating → resolved*, filter, and delete. Resolution time is recorded automatically. |
| **REST API** | Everything the UI does goes through a documented JSON API (below). |
| **Responsive UI** | Works on desktop and phone-sized screens. Plain CSS, no UI framework. |
| **Docker** | `docker compose up --build` starts MongoDB, the API and the web UI. |
| **Security** | HTTP Basic Authentication on the API, SSRF-hardened URL checks, MongoDB Atlas + Render deployment files. |

## Tech stack

- **Frontend:** React 18, Vite, plain CSS (the trend lines are a small inline SVG, no chart library)
- **Backend:** Node.js 20, Express 4, Mongoose 9
- **Database:** MongoDB 7 (stores services with their check history, and incidents)
- **Tests:** Node's built-in test runner, Supertest, and an in-memory MongoDB
- **Packaging:** Docker, Docker Compose, nginx (serves the built UI and proxies `/api`)

## Project structure

```
.
├── docker-compose.yml
├── render.yaml              # Render Blueprint (API web service + static UI)
├── client/                  # React app (Vite)
│   ├── src/
│   │   ├── App.jsx          # page layout, polling every 5 s
│   │   ├── api.js           # fetch wrapper for the REST API
│   │   └── components/      # MetricCard, ServicesPanel, IncidentsPanel
│   ├── nginx.conf           # static files + /api proxy (Docker)
│   └── Dockerfile
└── server/                  # Express API
    ├── src/
    │   ├── app.js           # routes + error handling
    │   ├── auth.js          # HTTP Basic Authentication middleware
    │   ├── ssrf.js          # SSRF-safe URL validation and outbound fetch
    │   ├── config.js        # environment configuration + startup validation
    │   ├── index.js         # startup: connect to MongoDB, start background jobs
    │   ├── systemMetrics.js # CPU / RAM / disk sampling (Node `os` + `fs.statfs`)
    │   ├── healthChecker.js # periodic HTTP checks
    │   └── models.js        # Service and Incident schemas
    ├── test/               # api, ssrf and config tests
    └── Dockerfile
```

## Run with Docker (recommended)

Requires Docker with Compose. Create a `.env` file next to `docker-compose.yml` (copy [`.env.example`](.env.example)) containing at least `BASIC_AUTH_USER` and a `BASIC_AUTH_PASSWORD` of 12+ characters; Compose refuses to start without them.

```bash
docker compose up --build
```

Then open **http://localhost:8080** and sign in with those credentials.

Stop with `Ctrl+C`; run `docker compose down` to remove the containers. Data lives in the `mongo-data` volume (`docker compose down -v` deletes it).

## Run without Docker (development)

Requires Node.js 20.19 or newer and a MongoDB instance (local install, or `docker run -p 27017:27017 mongo:7`). The API refuses to start without credentials, so set them first (or `AUTH_DISABLED=true`, development only):

```bash
export BASIC_AUTH_USER=admin BASIC_AUTH_PASSWORD=some-long-password   # PowerShell: $env:BASIC_AUTH_USER="admin"
# terminal 1 - API on http://localhost:5000
cd server
npm install
npm run dev

# terminal 2 - UI on http://localhost:5173 (proxies /api to port 5000)
cd client
npm install
npm run dev
```

Settings can be changed with environment variables; see [`.env.example`](.env.example).

## Run the tests

```bash
cd server
npm install
npm test
```

The suite (about 45 tests) covers the API, Basic Authentication, SSRF protection and configuration checks. The API tests start a temporary in-memory MongoDB, so no database needs to be running. **The first run downloads a MongoDB binary (roughly 100+ MB)** and can be slow. They cover health, metrics, incident CRUD and validation, service checks against local test servers, missing/wrong/valid credentials, blocked localhost/private/IPv6/obfuscated addresses, unsafe redirects, DNS-resolution and DNS-rebinding protection, timeouts and response-size limits.

## REST API

All endpoints are under `/api` and use JSON. Every endpoint except `GET /api/health` requires HTTP Basic Authentication (`401` otherwise).

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/health` | API and database status (`200` ok, `503` if MongoDB is disconnected) |
| GET | `/api/metrics` | Current CPU %, memory, disk and host info |
| GET | `/api/metrics/history` | Recent samples (CPU / memory / disk %), kept in memory |
| GET | `/api/services` | List monitored services with status, last response time and uptime % |
| POST | `/api/services` | Add a service: `{ "name": "...", "url": "https://..." }` (checked immediately) |
| POST | `/api/services/:id/check` | Run a health check now |
| GET | `/api/services/:id/history` | Recent check results for one service |
| DELETE | `/api/services/:id` | Stop monitoring a service |
| GET | `/api/incidents` | List incidents, newest first. Optional `?status=open\|investigating\|resolved` |
| POST | `/api/incidents` | Create: `{ "title", "severity", "affectedSystem", "description" }` |
| PATCH | `/api/incidents/:id` | Update any of `title`, `description`, `severity`, `status`, `affectedSystem` |
| DELETE | `/api/incidents/:id` | Delete an incident |

Errors return `{ "error": "..." }` with status `400` (validation / bad id / unsafe URL), `401`, `404` or `500`.

Example:

```bash
curl -u "$BASIC_AUTH_USER:$BASIC_AUTH_PASSWORD" -X POST http://localhost:8080/api/incidents \
  -H "Content-Type: application/json" \
  -d '{"title":"VPN not connecting","severity":"high","affectedSystem":"VPN"}'
```

## How it works

- **Metrics:** every 5 seconds the API reads CPU times, memory and disk from Node's `os` and `fs.statfs`. CPU % is calculated from the change in CPU times between two samples. The last 120 samples (10 minutes) are kept in memory for the trend lines.
- **Health checks:** every 30 seconds the API sends an HTTP `GET` to each service. A response with status 200–399 counts as *up*; anything else, a timeout (5 s in total, redirects included) or a connection error counts as *down*. Every URL goes through the SSRF checks described under [Security](#security). The last 50 results are stored on the service in MongoDB, and uptime % is calculated from them.
- **First start:** on an empty database one example service (the API's own `/api/health`) is added so the dashboard is not blank.
- **UI:** the React app polls the API every 5 seconds.

## Limitations

This is a small learning project, so please be aware of what it does not do:

- **It monitors one machine only:** the one running the API. There are no agents for monitoring other servers. Other systems can only be checked over HTTP.
- **In Docker the numbers describe the container's environment, not necessarily your computer.** CPU and memory come from the kernel Docker runs on (on Windows/macOS that is Docker Desktop's Linux VM), and the disk figure is for the container's filesystem. For the most meaningful numbers, run the API directly on the machine you want to monitor.
- **Metrics history is in memory** and resets when the API restarts. Services, their check history and incidents are stored in MongoDB.
- **One shared login, no user accounts, and no alerting** (no email, SMS or chat notifications; incidents are created manually). Access is protected by a single HTTP Basic Authentication username/password; there is no per-user audit trail, no lockout after failed attempts and no password reset. Use a long random password and HTTPS.
- **Health checks can only reach public internet addresses.** Services on localhost, private networks (10.x, 172.16-31.x, 192.168.x), link-local or reserved ranges are blocked on purpose (SSRF protection), so an internal LAN service cannot be monitored from a deployed copy.
- **On Render, the static UI files are public** (see [Security](#security)); only the data behind `/api` is protected.
- **Windows reports no load average** (shown as `0 / 0 / 0`).
- No UI tests; the automated tests cover the API only.

## License

Released under the [MIT License](LICENSE).

## Ideas for future improvements

Not implemented, just possible next steps: login and roles, email/Slack alerts, automatically opening an incident when a service goes down, persisting metrics history, and monitoring multiple machines with a lightweight agent.

## Security

### Basic Authentication

- The API requires HTTP Basic Authentication for every route except `GET /api/health` (which only reports `ok`/`degraded` and the database state, so Render and Docker health checks work).
- Credentials come only from the environment: `BASIC_AUTH_USER` and `BASIC_AUTH_PASSWORD`. Nothing is hardcoded and `.env` is git-ignored.
- Missing or wrong credentials get `401` with a `WWW-Authenticate: Basic` header; the browser then shows its own sign-in dialog and remembers the login for the session. Comparison is constant-time (SHA-256 digests + `timingSafeEqual`), and requests are rejected before their body is parsed.
- **Fail closed:** the server will not start without credentials (`AUTH_DISABLED=true` is a development-only escape hatch and is refused when `NODE_ENV=production`). In production the password must be at least 12 characters.
- Basic Authentication only protects the connection if it is served over HTTPS (Render provides this). There is no rate limiting or lockout, so choose a long random password.

**What is and is not protected on Render.** Render Static Sites cannot password-protect their own files, and this project does not use a custom proxy to add that. So in the Render deployment:

| Part | Protected? |
|---|---|
| All data and actions (`/api/*`: metrics, services, incidents) | **Yes** – Basic Authentication, enforced by the API |
| The static UI files (HTML, JS, CSS) | **No** – anyone with the URL can download them. They contain no data and no secrets. |

Anyone opening the site sees an empty shell and a sign-in prompt, never your data. If you also need the page itself to be private, you would have to serve the UI from a service you control (for example the nginx container in `client/`, or Express) instead of a Static Site.

### SSRF protection

Every feature that makes an outbound request (service health checks, including "Check now" and the 30-second background checks) goes through `server/src/ssrf.js`:

- Only `http://` and `https://`; URLs with embedded credentials, malformed URLs and over-long URLs are rejected.
- `localhost`, `*.localhost`, `*.local`, `*.internal` and similar names are rejected; IP literals in any notation (`2130706433`, `0x7f.1`, `[::ffff:127.0.0.1]` …) are normalised and checked.
- Blocked ranges: loopback, private (10/8, 172.16/12, 192.168/16), link-local incl. cloud metadata (169.254/16), CGNAT, multicast, reserved/broadcast, documentation ranges; IPv6 loopback/unspecified, IPv4-mapped, NAT64, 6to4, unique-local, link-local, multicast.
- The host name is resolved once, **every** returned address must be public, and the connection is then made to that validated address (DNS pinning), so a later DNS answer cannot redirect the request (DNS rebinding).
- Redirects are followed manually (max 3) and each destination is validated again from scratch.
- 5 s total deadline (DNS + connect + redirects), 1 MiB response cap whenever a body is read (health checks read no body at all, only the status line).
- Errors shown to users are fixed messages ("The connection was refused", "The URL points to a blocked … address"), never raw system errors.
- A URL that is blocked when you add it gets `400`. An old stored URL that has become blocked is shown as *down* and never requested.
- The built-in "IT Monitor API (self check)" service is the only exception: it is flagged by server code (it cannot be set through the API) and always checks this server's own `/api/health`.

Consequence: you cannot monitor services on localhost or a private network.

## Deploy for free on MongoDB Atlas + Render

Architecture: **Render Web Service** (Docker, `server/Dockerfile`) for the API → **MongoDB Atlas M0** for data. A **Render Static Site** serves the built React app from `client/` and forwards `/api/*` to the API with a rewrite rule, so `api.js` keeps its relative `/api` URLs and the browser only talks to one origin (no CORS, no backend URL or secrets in frontend code).

### 1. MongoDB Atlas (M0 Free)

1. Sign up at <https://www.mongodb.com/cloud/atlas> and create a project.
2. **Create → Shared / M0 Free**, pick a provider and region (ideally close to your Render region), name the cluster.
3. **Database Access → Add New Database User**: choose *Password* authentication, a username and a long random password (avoid `@ : / ?` in the password or URL-encode them), role *Read and write to any database* (or restricted to the `it_monitor` database).
4. **Network Access → Add IP Address**. Render's free services have no fixed outbound IP, so choose **Allow access from anywhere (`0.0.0.0/0`)**. This is the usual free-tier setup; the database is still protected by its username and password. (Fixed-IP options need a paid Render plan.)
5. **Database → Connect → Drivers** and copy the connection string, e.g.

   ```
   mongodb+srv://<user>:<password>@<cluster>.mongodb.net/it_monitor?retryWrites=true&w=majority
   ```

   Replace `<user>`/`<password>` and put the database name (`it_monitor`) before the `?`. This whole string is your `MONGO_URI`. Keep it secret; it is only ever set on the API service.

Note: M0 clusters are paused after a long period of inactivity; resume them in the Atlas UI if the API reports it cannot connect.

### 2. Put the project on GitHub

Push this folder to a GitHub (or GitLab) repository. `.env` files are git-ignored; double-check no secret is committed.

### 3. Render – Blueprint (recommended)

1. In Render choose **New → Blueprint**, connect the repo; Render reads [`render.yaml`](render.yaml) and proposes two services: `it-support-monitoring-api` (Web Service, Docker, **Free**) and `it-monitor-ui` (Static Site).
2. When prompted, enter the three secret values for the API: `MONGO_URI`, `BASIC_AUTH_USER`, `BASIC_AUTH_PASSWORD` (12+ characters).
3. Apply. After the first deploy, open `it-support-monitoring-api` and note its URL (`https://<name>.onrender.com`).
4. **Check the rewrite target.** `render.yaml` assumes the API URL is `https://it-support-monitoring-api.onrender.com`. Service names are global, so Render may have added a suffix. If the URL differs, edit `destination` in `render.yaml` (or in the Static Site's **Redirects/Rewrites** page: source `/api/*`, destination `https://<your-api-url>/api/:splat`, action *Rewrite*), then redeploy the UI.
5. Open the static site URL; your browser asks for the username and password.

> **Why the UI calls a relative `/api` instead of the backend URL:** the browser's sign-in prompt only works for same-origin requests, so the Static Site forwards `/api/*` to the backend. Pointing the frontend straight at `https://it-support-monitoring-api.onrender.com` would fail (no prompt, and CORS preflights are rejected). If the dashboard shows "The /api route is not connected to the backend", the rewrite rule is missing or listed after the `/*` rule: in the Static Site go to **Redirects/Rewrites** and make sure `/api/*` → `https://it-support-monitoring-api.onrender.com/api/:splat` (**Rewrite**) is first.

### 3b. Render – manual setup (instead of a Blueprint)

**API:** New → Web Service → your repo → Runtime **Docker**, Dockerfile path `./server/Dockerfile`, Docker context `./server`, Instance type **Free**, Health Check Path `/api/health`, then add the environment variables below.

**UI:** New → Static Site → your repo → Root Directory `client`, Build Command `npm ci && npm run build`, Publish Directory `dist`. Under **Redirects/Rewrites** add `/api/*` → `https://<your-api-url>/api/:splat` (**Rewrite**) and, optionally, `/*` → `/index.html` (**Rewrite**), with the `/api/*` rule first.

### Environment variables on Render (API service only)

| Variable | Required | Value |
|---|---|---|
| `MONGO_URI` | **yes** (secret) | Atlas connection string from step 1 |
| `BASIC_AUTH_USER` | **yes** (secret) | Login name for the dashboard |
| `BASIC_AUTH_PASSWORD` | **yes** (secret) | 12+ characters; the API refuses to start otherwise |
| `NODE_ENV` | yes | `production` (set by the Dockerfile and `render.yaml`) |
| `PORT` | no | Injected by Render (10000); the app listens on it |
| `CORS_ORIGIN`, `HEALTH_CHECK_INTERVAL_MS`, `HEALTH_CHECK_TIMEOUT_MS`, `HEALTH_CHECK_MAX_REDIRECTS`, `MAX_RESPONSE_BYTES`, `MONGO_MAX_POOL_SIZE`, `METRICS_INTERVAL_MS` | no | Optional tuning, see [`.env.example`](.env.example) |

The Static Site needs **no** environment variables, and none should be added (anything in a static site's build is public).

### Free-tier behaviour: spin-down and wake-up

Render Free web services **spin down after 15 minutes without incoming requests**. The next request wakes the service, which takes **roughly 30–60 seconds** (container start, MongoDB connection); until then the dashboard shows "API unreachable" or the sign-in prompt is slow. While it is asleep, **no health checks run and no metrics are collected**, so uptime percentages only reflect the time the service was awake. Keeping it awake needs a paid instance (or an external pinger, which uses your free monthly instance hours). The "system health" figures describe the Render container, not your own machines. Free Static Sites do not sleep.

### After deploying: verify

```bash
curl -i https://<api-url>/api/health                                   # 200, no credentials needed
curl -i https://<api-url>/api/services                                 # 401
curl -i -u "USER:PASSWORD" https://<api-url>/api/services              # 200
curl -i -u "USER:PASSWORD" https://<ui-url>/api/services               # 200 = the rewrite forwards credentials
```

If the last command returns 401 with correct credentials, Render's rewrite is not forwarding the `Authorization` header in your setup; this could not be tested from the development machine, so check it on first deploy. In that case use the API URL directly or serve the UI from the API instead of a Static Site.
