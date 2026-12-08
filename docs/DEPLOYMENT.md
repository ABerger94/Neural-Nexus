# Neural Nexus cloud deployment architecture

Status: architecture selected; deployment is not live yet.

## Target

Meta Muse (cloud runtime) calls a stable HTTPS API hosted by Neural Nexus. Neural Nexus owns memory persistence, agent authentication, retrieval, relationship storage, and AI-provider access. Meta Muse receives only its own agent token; it never receives OpenRouter or Gemini credentials.

## Free-tier target stack

- **API compute:** Render free Node web service, connected to this GitHub repository and the deployment branch.
- **Durable database:** Turso free SQLite-compatible database.
- **AI:** OpenRouter and Gemini, configured independently for chat and embeddings through server-side environment variables.
- **Client:** Meta Muse sends HTTPS requests to the Render service URL using `Authorization: Bearer <META_MUSE_AGENT_TOKEN>`.

This is a prototype / low-volume deployment, not an always-on production SLA. Render free web services sleep after 15 minutes of inactivity and may take about a minute to wake. Never use the Render container filesystem as the canonical memory store.

## Required engineering work before deployment

The current server uses `better-sqlite3` and opens `DATABASE_PATH` on the local filesystem in `server/db.ts`. That is not durable on Render free. Before deploying, replace the local-only database implementation with a Turso/libSQL-backed adapter and update database call sites to use the adapter's async API. Preserve the existing schema, indexes, uniqueness rules, foreign keys, and transactional batch writes. Add a migration for existing databases, including the `memories.status` column, rather than relying only on `CREATE TABLE IF NOT EXISTS`.

The current server binds to `127.0.0.1` by default. Set the hosted bind address to `0.0.0.0` (or the platform-provided host behavior) and use the platform-provided `PORT`. The CORS allowlist currently contains only localhost origins; define an explicit production allowlist or disable browser CORS if only server-to-server Meta Muse calls are used. CORS is not an authentication mechanism.

Before deployment, verify that `registerWorkspaceRoutes` is registered exactly once, the public `/api/v1/*` endpoints are protected by per-agent bearer authentication, and user-facing local workspace routes are not unintentionally exposed. Ensure every read, update, delete, search, recall, and relationship operation is scoped to the authenticated agent; current API code should be reviewed for cross-agent ID access before public exposure.

## Secrets and configuration

Set these as Render environment variables; do not commit real values:

- `HOST=0.0.0.0`
- `PORT` supplied by Render
- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN`
- `AGENT_API_KEYS` containing a JSON map such as `{"meta-muse":"<unique random secret, at least 32 characters>"}`
- `AI_CHAT_PROVIDER` and `AI_EMBEDDING_PROVIDER` (`openrouter` or `gemini`)
- The selected provider API key(s) and model names: `OPENROUTER_API_KEY`, `OPENROUTER_CHAT_MODEL`, `OPENROUTER_EMBEDDING_MODEL`, `GEMINI_API_KEY`, `GEMINI_CHAT_MODEL`, `GEMINI_EMBEDDING_MODEL`

Use a unique, randomly generated token for Meta Muse. Rotate it if it is exposed. Do not reuse either AI provider key as an agent token.

## Stable API contract

The current route implementation in `server/routes/workspace.ts` exposes these agent endpoints:

| Method | Path                     | Purpose                                                                    |
| ------ | ------------------------ | -------------------------------------------------------------------------- |
| GET    | `/api/v1/health`         | Authenticated health check                                                 |
| POST   | `/api/v1/memories`       | Create or upsert one memory                                                |
| POST   | `/api/v1/memories/batch` | Batch memory capture                                                       |
| GET    | `/api/v1/memories/:id`   | Fetch a memory                                                             |
| PATCH  | `/api/v1/memories/:id`   | Update a memory                                                            |
| DELETE | `/api/v1/memories/:id`   | Delete a memory                                                            |
| POST   | `/api/v1/search`         | Text search                                                                |
| POST   | `/api/v1/recall`         | Semantic recall when embeddings are configured, lexical fallback otherwise |
| POST   | `/api/v1/recall/answer`  | Answer from retrieved memory context                                       |
| POST   | `/api/v1/relationships`  | Create a suggested relationship                                            |
| GET    | `/api/v1/agents`         | Agent memory activity                                                      |

The API contract should be treated as versioned. Avoid breaking these paths once Meta Muse is connected. Add request/response examples and contract tests before declaring the integration ready.

## Deployment sequence

1. Complete the Turso database adapter and schema migrations.
2. Add automated tests for authentication, tenant isolation, CRUD, batch upserts, recall, and relationships.
3. Add a Render deployment blueprint and health-check configuration.
4. Create the Turso database and Render service in the user's accounts.
5. Configure secrets in Render's environment settings.
6. Deploy and verify the public HTTPS health endpoint.
7. Create the Meta Muse agent token and configure Meta Muse with the base URL and token.
8. Run a round-trip test: save a memory from Meta Muse, recall it in a separate request, update it, and verify persistence after an API redeploy/restart.

## Operational caveats

- Render free compute can sleep; the first request after inactivity may be slow.
- Turso free usage quotas and terms can change; monitor usage and maintain independent exports/backups for important memories.
- External AI calls may incur provider charges even when API hosting and database usage remain within free quotas. Set provider-side budgets/limits where available.
- The repository is currently public. Keep all credentials out of Git and consider making the repository private if future changes include sensitive configuration or test fixtures.
