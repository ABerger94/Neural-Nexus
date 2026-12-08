# Neural Nexus

A personal cognitive workspace: searchable memories, an evolving knowledge graph, and shared contextual recall for AI agents.

## Stack

- React + TypeScript + Vite + React Flow
- Fastify + TypeScript API
- SQLite persistence
- OpenAI-compatible external embedding and chat APIs (no local model required)

## Setup

Requires Node.js 20.19+ or 22.12+.

```powershell
npm install
Copy-Item .env.example .env
npm run dev
```

Open http://127.0.0.1:5173. API: http://127.0.0.1:4317.

Configure `AI_API_KEY`, `AI_MODEL`, and `EMBEDDING_MODEL` in `.env` to enable extraction, grounded reasoning, and semantic embeddings. The API key stays server-side. Without an embedding model, recall falls back to lexical ranking.

Configure per-agent secrets using `AGENT_API_KEYS`; see [Agent API](docs/AGENT_API.md) and [Meta Muse integration](docs/META_MUSE_INTEGRATION.md).

The API binds to localhost by default. For remote agents, use HTTPS over a private VPN/network boundary. Do not expose it directly to the public internet.

## Privacy

Memories are stored in the local SQLite database. When AI features are enabled, text sent to extraction, embedding, or reasoning endpoints is sent to the external provider configured by the operator. Do not configure a provider until its data handling is acceptable. Never commit credentials.
