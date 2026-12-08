# Agent API v1

Base URL: `http://127.0.0.1:4317/api/v1`. Authenticate with `Authorization: Bearer <agent-secret>`. Set `AGENT_API_KEYS` to JSON mapping agent IDs to unique secrets of at least 32 characters.

| Method | Endpoint         | Purpose                                                                                        |
| ------ | ---------------- | ---------------------------------------------------------------------------------------------- |
| POST   | /memories        | Create a memory; matching external IDs submit an amendment for review                          |
| POST   | /memories/batch  | Batch create (1–100); matching external IDs submit amendments                                  |
| GET    | /memories/:id    | Retrieve an owned or explicitly shared memory                                                  |
| PATCH  | /memories/:id    | Propose an amendment to an owned or explicitly shared memory (returns 202; does not overwrite) |
| GET    | /amendments/:id  | Check the status of an amendment on a memory this agent can access                             |
| DELETE | /memories/:id    | Archive a memory owned by this agent while preserving its history                              |
| POST   | /search          | Hybrid keyword + semantic search with relevance reranking                                      |
| POST   | /search/evaluate | Evaluate retrieval against labeled relevant-memory IDs (precision, recall, MRR, nDCG)          |
| POST   | /recall          | Hybrid recall with semantic and keyword fallback                                               |
| POST   | /recall/answer   | Grounded AI answer with source IDs                                                             |
| POST   | /relationships   | Suggest a graph relationship                                                                   |
| GET    | /agents          | Agent memory counts                                                                            |
| GET    | /templates       | Memory type templates and their structured fields                                              |

Example memory:

```json
{
  "title": "Project decision",
  "content": "We selected SQLite for local persistence.",
  "tags": ["project", "decision"],
  "source": "meta-muse",
  "external_id": "decision-2026-001",
  "metadata": { "project": "Neural Nexus" }
}
```

Use a stable `external_id` to identify the same logical memory across retries. Repeated identical amendment submissions are deduplicated while pending. Memory operations are scoped to the authenticated agent by default. Only the owner can share a memory in its detail drawer by setting `metadata.shared` to `true`; shared memories become readable and searchable by all authenticated agents, and any agent may propose an amendment. Sharing permissions remain owner-controlled and cannot be changed through agent amendments. Agent tokens cannot read or amend another agent's private memories. Archiving remains restricted to the memory's owning agent, and shared memories can only be archived by the owner.

The local desktop API additionally exposes `GET /api/memories`, `POST /api/memories`, `PATCH/DELETE /api/memories/:id`, `GET /api/graph`, `GET /api/stats`, `GET /api/diagnostics`, `GET /api/duplicates`, and extraction review routes. Diagnostics expose provider configuration, recent success/failure latency events, extraction job failures, embedding coverage, and relationship counts without returning provider credentials. Duplicate detection returns exact normalized-content matches and near matches above a configurable threshold; it is read-only and never merges or archives records automatically. Extraction candidates can be edited and selectively approved with `POST /api/extract/:jobId/approve` using `{\"candidates\":[{\"sourceIndex\":0,\"type\":\"fact\",\"title\":\"...\",\"content\":\"...\",\"tags\":[],\"confidence\":0.9}]}`; omitted candidates are rejected, and relationship suggestions are created only when both referenced candidates are approved. `POST /api/extract/:jobId/reject` rejects the entire pending extraction without saving memories. Agent `POST /api/v1/search` and `POST /api/v1/recall` use hybrid retrieval: SQLite FTS5 keyword ranking is fused with semantic embedding similarity when an embedding provider is configured, then reranked using query-term coverage, title matches, and phrase matches. Responses include a `mode` (`keyword`, `semantic`, or `hybrid`) and relevance diagnostics; private memories remain excluded by the agent visibility filter. `POST /api/v1/search/evaluate` accepts labeled `{query,relevantIds}` cases and returns precision@k, recall@k, mean reciprocal rank, and nDCG@k for retrieval regression checks. Those routes are intended only for the localhost-bound desktop interface. They return 404 when `NODE_ENV=production`; do not enable them on the public service.

## Structured fields (memory templates)

Memories of type `person`, `decision`, `recipe` or `project` can carry a `fields` object with the keys defined by that type's template; `GET /api/v1/templates` lists them. Other memory types carry no fields.

| Type     | Fields                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------------ |
| person   | `role`, `organization`, `relationship`, `howWeMet`, `birthday` (date), `contact`                                         |
| decision | `options` (list), `choice`, `reasoning`, `decidedOn` (date), `status` (`proposed`, `decided`, `revisited` or `reversed`) |
| recipe   | `ingredients` (list), `steps` (list), `servings`, `prepTime`, `cookTime`                                                 |
| project  | `goal`, `status` (`planned`, `active`, `paused`, `done` or `cancelled`), `deadline` (date), `stakeholders` (list)        |

Text fields are strings of up to 2,000 characters; list fields are arrays of up to 100 strings. Dates are `YYYY-MM-DD`, `YYYY-MM`, `YYYY`, or `--MM-DD` when the year is unknown. Empty values are dropped. An unknown key, a malformed date, or an invalid choice returns HTTP 400 with `error: "invalid_fields"` and a `details` list (batch requests also return the failing `index`).

```json
{
  "type": "decision",
  "title": "Use SQLite for local storage",
  "content": "We chose SQLite over Postgres for the desktop app.",
  "fields": {
    "options": ["SQLite", "Postgres"],
    "choice": "SQLite",
    "reasoning": "No server to run; FTS5 covers search.",
    "status": "decided"
  }
}
```

Field values are included in keyword search, semantic embeddings and version history. A PATCH that sends `fields` replaces the whole object, so send every value you want to keep. Changing a memory's type drops fields the new type does not define. AI extraction fills fields for these types where the source text states them; the owner can edit them before approving.

## Topic maps (owner only)

The owner can group active memories into topics, which the Knowledge Graph draws as areas. Topics are workspace-wide and only available through the local owner API, so they are not exposed to agents.

- `POST /api/topics/rebuild` with optional `{"count": 2-30, "useAI": true}` clusters memories. It uses cached embeddings when every memory has one for the active embedding model, otherwise TF-IDF keywords (title, tags and fields weighted above body text). Unless `count` is given, the number of topics is chosen by simplified silhouette, preferring fewer topics when scores are close and avoiding topics of one or two memories. Topics are named after a tag most of their memories share, or their most distinctive keywords. If a chat provider is configured and `useAI` is not `false`, memory titles and keywords are sent to it to suggest short names.
- `GET /api/topics` lists topics with counts and keywords, plus how many active memories are not in a topic yet (for example, memories added since the last rebuild).
- `POST /api/topics`, `PATCH /api/topics/:id` (`name`, `description`, `color`) and `DELETE /api/topics/:id` manage topics. Renaming a topic locks its name.
- `PUT /api/memories/:id/topic` with `{"topicId": "..."}` moves a memory into a topic and pins it; `{"topicId": null}` removes it from its topic.

A rebuild reuses a previous topic (its id, colour and any locked name) when a new cluster shares at least half its members, and it leaves pinned memories where the owner put them. `GET /api/graph` and `GET /api/memories` include each memory's `topicId`.

## Meta Muse connection

Meta Muse is a client of this API; it does not need a Neural Nexus source-code integration. Configure a dedicated key under `AGENT_API_KEYS` and connect it to the deployed API base URL.

- Base URL: `https://YOUR-NEURAL-NEXUS-HOST/api/v1`
- Header: `Authorization: Bearer YOUR_META_MUSE_KEY`
- Health: `GET /health`
- Save: `POST /memories`
- Batch save: `POST /memories/batch`
- Recall: `POST /recall`
- Grounded answer: `POST /recall/answer`

Use `external_id` to identify a logical memory across retries. A matching existing record is amended through owner review; identical pending proposals are deduplicated. Keep provider keys only in the Neural Nexus server environment, never in Meta Muse.

## Memory governance and amendments

Agent PATCH requests are proposals, not direct writes. This includes shared memories, allowing competing agents to suggest different corrections without overwriting one another. The response includes `amendmentId`, `status: "pending_review"`, and `conflictDetected`. The owner reviews proposals in the Neural Nexus memory detail drawer. Approved proposals create a new immutable version and refresh the semantic embedding. Rejected proposals leave the current memory unchanged.

- Local owner UI: `GET /api/memories/:id/versions` lists prior snapshots and actor attribution.
- Local owner UI: `POST /api/memories/:id/revert/:versionId` restores a previous snapshot while preserving the current state in history.
- Local owner UI: `GET /api/amendments` lists pending proposals.
- Local owner UI: `POST /api/amendments/:id/review` with `{"status":"approved"}` or `{"status":"rejected"}` reviews a proposal.
- Local owner UI: `GET /api/memories/:id/conflicts` lists unresolved competing proposals.
- Local owner UI: `GET /api/memories/:id/sources` lists preserved source records.
- Local owner UI: `POST /api/memories/merge` with `{"primaryId":"...","duplicateId":"..."}` merges a duplicate into the primary record, retains source snapshots, rehomes relationships, and archives the duplicate.

A proposal is rejected with HTTP 409 if the memory changed after the proposal was created; the owner must review the latest version and ask the agent to resubmit. Competing proposals that change the same field to different values are flagged as conflicts. Local owner routes remain disabled unless `ENABLE_LOCAL_WORKSPACE_ROUTES=true` and must only be exposed on the trusted local desktop interface.

## Archiving and restoration

Deleting through the agent API now archives the memory instead of physically deleting it. Archived memories are excluded from normal search and recall, but their version history and source records remain available. The owner can restore an archived memory through the local `POST /api/memories/:id/restore` endpoint or the Memory Library's Archived status filter and detail drawer.

## Entity API (Milestone 2)

Entities are scoped to the authenticated agent. Canonical names are normalized with Unicode NFKC, case folding, and punctuation/whitespace normalization. Resolution uses exact canonical-name or registered-alias matches within the same agent and entity type; the API does not silently fuzzy-merge entities.

| Method | Endpoint               | Purpose                                                                                                  |
| ------ | ---------------------- | -------------------------------------------------------------------------------------------------------- |
| GET    | /entities              | List/search the authenticated agent's entities (optional `q`, `type`, `limit`)                           |
| POST   | /entities              | Resolve or create an entity; accepts `name`, `type`, optional `description`, `aliases`, and `confidence` |
| GET    | /entities/:id          | Read an entity and its visible memory mentions                                                           |
| POST   | /entities/:id/aliases  | Add an alias; conflicting aliases return HTTP 409                                                        |
| GET    | /memories/:id/entities | List entity mentions attached to an accessible memory                                                    |
| POST   | /memories/:id/entities | Attach an agent-owned entity to an accessible memory                                                     |

Extraction now returns entity candidates and memory-specific mentions alongside memory candidates. The owner approval step resolves entities and writes mention links only for approved memory candidates. Unsupported entity candidates are discarded. Entity merging, fuzzy resolution, and typed entity-to-entity relationships are intentionally not automatic in this initial foundation.
