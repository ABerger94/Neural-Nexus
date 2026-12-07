# Agent API v1

Base URL: `http://127.0.0.1:4317/api/v1`. Authenticate with `Authorization: Bearer <agent-secret>`. Set `AGENT_API_KEYS` to JSON mapping agent IDs to unique secrets of at least 32 characters.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /memories | Create or upsert a memory |
| POST | /memories/batch | Batch upload (1–100) |
| GET | /memories/:id | Retrieve a memory owned by this agent |
| PATCH | /memories/:id | Update a memory owned by this agent |
| DELETE | /memories/:id | Delete a memory owned by this agent |
| POST | /search | Literal search |
| POST | /recall | Semantic recall (lexical fallback) |
| POST | /recall/answer | Grounded AI answer with source IDs |
| POST | /relationships | Suggest a graph relationship |
| GET | /agents | Agent memory counts |

Example memory:
```json
{"title":"Project decision","content":"We selected SQLite for local persistence.","tags":["project","decision"],"source":"meta-muse","external_id":"decision-2026-001","metadata":{"project":"Neural Nexus"}}
```
Use a stable external_id for idempotent retries. All memory reads, writes, updates, deletes, searches, recalls, and relationship creation are scoped to the authenticated agent. Agent tokens cannot access another agent's memories.

The local desktop API additionally exposes `GET /api/memories`, `POST /api/memories`, `PATCH/DELETE /api/memories/:id`, `GET /api/graph`, `GET /api/stats`, and extraction review routes. Those routes are intended only for the localhost-bound desktop interface. They return 404 when `NODE_ENV=production`; do not enable them on the public service.

## Meta Muse connection

Meta Muse is a client of this API; it does not need a Neural Nexus source-code integration. Configure a dedicated key under `AGENT_API_KEYS` and connect it to the deployed API base URL.

- Base URL: `https://YOUR-NEURAL-NEXUS-HOST/api/v1`
- Header: `Authorization: Bearer YOUR_META_MUSE_KEY`
- Health: `POST /health`
- Save: `POST /memories`
- Batch save: `POST /memories/batch`
- Recall: `POST /recall`
- Grounded answer: `POST /recall/answer`

Use `external_id` for idempotent memory writes. Keep provider keys only in the Neural Nexus server environment, never in Meta Muse.
