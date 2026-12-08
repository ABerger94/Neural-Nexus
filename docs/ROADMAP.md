# Neural Nexus implementation roadmap

## Milestone 1 — Reliable Memory Operations

- [x] Manual memory capture, browse, search, detail, edit and archive
- [x] SQLite persistence, provenance, version history and amendment review
- [x] External embedding adapter, cache, semantic recall and lexical fallback
- [x] AI-assisted extraction with explicit human approval
- [x] Hybrid retrieval, reranking, duplicate detection and relevance evaluation
- [x] Provider diagnostics and Memory Health dashboard

## Milestone 2 — Knowledge Intelligence

- [x] Entity schema: canonical entities, aliases and memory-entity mentions
- [x] Deterministic entity resolution by normalized canonical name and aliases
- [x] Entity CRUD/read APIs with per-agent isolation
- [x] Entity and mention extraction in the human-reviewed extraction workflow
- [ ] Entity merge and alias conflict review
- [ ] Typed entity-to-entity relationship discovery and review
- [ ] Contradiction detection with evidence and owner review
- [ ] Temporal memory model and time-aware retrieval
- [x] Topic maps: memories clustered into named themes and drawn as areas on the graph
- [x] Structured memory templates (person, decision, recipe, project) filled by extraction
- [ ] Entity-centric graph visualization
- [ ] Assign new memories to the nearest topic automatically instead of waiting for a rebuild

## Milestone 3 — Agent Memory Platform

- [x] Per-agent bearer authentication and scoped memory API
- [x] Meta Muse client contract and integration guide
- [ ] Wire the client into the actual Meta Muse cloud runtime
- [ ] Context assembly API with token budgets and provenance
- [ ] Retrieval feedback capture and ranking improvements
- [ ] Fine-grained agent permissions and sharing controls
- [ ] Agent analytics and usage reporting

## Milestone 4 — Autonomous Maintenance

- [ ] Persistent job queue with leases, retries and idempotency
- [ ] Scheduled extraction and entity refresh
- [ ] Stale-memory detection and review queue
- [ ] Duplicate/conflict review workflow improvements
- [x] Initial Memory Health dashboard and provider diagnostics
- [ ] Maintenance settings and operator controls

## Milestone 5 — Production Readiness

- [ ] Worker architecture and graceful shutdown
- [ ] Vector indexing abstraction and provider/model versioning
- [ ] Versioned database migrations
- [ ] Backup, restore and export verification
- [ ] Structured monitoring, health checks and alerting
- [ ] Deployment hardening and hosted database adapter

## Current implementation note

Milestone 2 entity foundation is being developed on `milestone-2/entity-intelligence-foundation`. Entity extraction remains approval-gated: candidate entities and mentions are only persisted when the associated memory candidates are approved. Exact normalized-name and alias matches are automatic; fuzzy matches and entity merges must remain reviewable to avoid silently combining distinct real-world entities.
