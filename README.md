# Neural Nexus

Neural Nexus is a personal cognitive workspace: a searchable memory store, knowledge graph, and shared memory service for AI agents.

## Stack

- React + TypeScript + Vite desktop-style web interface
- Fastify + TypeScript API server
- SQLite persistence
- Per-agent API credentials
- Optional external AI provider integration (no local model required)

## Requirements

- Node.js 20.19+ or 22.12+
- npm

## Run locally

```powershell
npm install
Copy-Item .env.example .env
npm run dev
```

Open http://127.0.0.1:5173. The API listens on http://127.0.0.1:4317.

## Agent API

See [docs/AGENT_API.md](docs/AGENT_API.md) for authentication, memory ingestion, batch uploads, search, recall, and graph relationships.

The API binds to localhost by default. Do not expose it directly to the public internet. For remote agents, use a private VPN/network and HTTPS.

## Project status

Early MVP foundation. The initial milestone is the local application shell and a secure, documented agent memory API. Semantic embeddings, AI-assisted ingestion, graph visualization, and richer synchronization are planned follow-on work.
