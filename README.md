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

## Tech stack

- **Frontend:** React 18, Vite, plain CSS (the trend lines are a small inline SVG, no chart library)
- **Backend:** Node.js 20, Express 4, Mongoose 8
- **Database:** MongoDB 7 (stores services with their check history, and incidents)
- **Tests:** Node's built-in test runner, Supertest, and an in-memory MongoDB
- **Packaging:** Docker, Docker Compose, nginx (serves the built UI and proxies `/api`)

## Project structure

```
.
├── docker-compose.yml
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
    │   ├── index.js         # startup: connect to MongoDB, start background jobs
    │   ├── systemMetrics.js # CPU / RAM / disk sampling (Node `os` + `fs.statfs`)
    │   ├── healthChecker.js # periodic HTTP checks
    │   └── models.js        # Service and Incident schemas
    ├── test/api.test.js
    └── Dockerfile
```

## Run with Docker (recommended)

Requires Docker with Compose.

```bash
docker compose up --build
```

Then open **http://localhost:8080**.

Stop with `Ctrl+C`; run `docker compose down` to remove the containers. Data lives in the `mongo-data` volume (`docker compose down -v` deletes it).

## Run without Docker (development)

Requires Node.js 18.15 or newer and a MongoDB instance (local install, or `docker run -p 27017:27017 mongo:7`).

```bash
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

The 7 API tests start a temporary in-memory MongoDB, so no database needs to be running. **The first run downloads a MongoDB binary (roughly 100+ MB)** and can be slow. The tests cover health, metrics, incident CRUD and validation, and service checks against a local test HTTP server (a healthy URL, a 500 response and a refused connection).

## REST API

All endpoints are under `/api` and use JSON.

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

Errors return `{ "error": "..." }` with status `400` (validation / bad id), `404` or `500`.

Example:

```bash
curl -X POST http://localhost:8080/api/incidents \
  -H "Content-Type: application/json" \
  -d '{"title":"VPN not connecting","severity":"high","affectedSystem":"VPN"}'
```

## How it works

- **Metrics:** every 5 seconds the API reads CPU times, memory and disk from Node's `os` and `fs.statfs`. CPU % is calculated from the change in CPU times between two samples. The last 120 samples (10 minutes) are kept in memory for the trend lines.
- **Health checks:** every 30 seconds the API sends an HTTP `GET` to each service. A response with status 200–399 counts as *up*; anything else, a timeout (5 s) or a connection error counts as *down*. The last 50 results are stored on the service in MongoDB, and uptime % is calculated from them.
- **First start:** on an empty database one example service (the API's own `/api/health`) is added so the dashboard is not blank.
- **UI:** the React app polls the API every 5 seconds.

## Limitations

This is a small learning project, so please be aware of what it does not do:

- **It monitors one machine only:** the one running the API. There are no agents for monitoring other servers. Other systems can only be checked over HTTP.
- **In Docker the numbers describe the container's environment, not necessarily your computer.** CPU and memory come from the kernel Docker runs on (on Windows/macOS that is Docker Desktop's Linux VM), and the disk figure is for the container's filesystem. For the most meaningful numbers, run the API directly on the machine you want to monitor.
- **Metrics history is in memory** and resets when the API restarts. Services, their check history and incidents are stored in MongoDB.
- **No authentication or user accounts, and no alerting** (no email, SMS or chat notifications; incidents are created manually). Do not expose it to the public internet as-is.
- **Anyone who can reach the API can make the server request an arbitrary `http(s)` URL** (that is how health checks work). Keep it on a trusted network.
- **Windows reports no load average** (shown as `0 / 0 / 0`).
- No UI tests; the automated tests cover the API only.

## License

Released under the [MIT License](LICENSE).

## Ideas for future improvements

Not implemented, just possible next steps: login and roles, email/Slack alerts, automatically opening an incident when a service goes down, persisting metrics history, and monitoring multiple machines with a lightweight agent.
