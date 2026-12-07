# Neural Nexus Agent API v1

Base URL: `http://127.0.0.1:4317/api/v1`

## Authentication

Set `AGENT_API_KEYS` in `.env` to a JSON object mapping agent IDs to unique secrets (minimum 32 characters). Example:

```env
AGENT_API_KEYS={"aria":"replace-with-a-64-character-random-secret"}
```

Generate a secret with:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Send `Authorization: Bearer YOUR_SECRET` or `X-API-Key: YOUR_SECRET`. Keep secrets server-side and never commit real keys.

## Endpoints

| Method | Path | Description |
|---|---|---|
| GET | `/health` | Authenticated agent health |
| POST | `/memories` | Upload or idempotently upsert a memory |
| POST | `/memories/batch` | Upload 1–100 memories transactionally |
| GET | `/memories/:id` | Read a shared memory |
| PATCH | `/memories/:id` | Update a memory owned by this agent |
| DELETE | `/memories/:id` | Delete a memory owned by this agent |
| POST | `/search` | Literal text search |
| POST | `/recall` | Ranked lexical context retrieval plus graph relationships |
| POST | `/relationships` | Suggest a relationship between memories |
| GET | `/agents` | Agent activity and memory counts |

All agent routes require authentication. Agents can read shared memories, but can only update or delete memories they created. Relationships are marked `suggested`.

## Upload example

```json
{
  "type": "memory",
  "title": "ARIA provider architecture",
  "content": "ARIA uses a configurable chain of model providers.",
  "tags": ["ARIA", "architecture"],
  "source": "ARIA-Agent",
  "external_id": "aria-architecture-001",
  "confidence": 1,
  "metadata": { "project": "ARIA", "category": "technical" }
}
```

An `external_id` is unique per agent. Retrying the same upload updates the existing memory rather than duplicating it.

## Python client example

```python
import requests

BASE = "http://127.0.0.1:4317/api/v1"
HEADERS = {"Authorization": "Bearer YOUR_AGENT_SECRET"}

def remember(title, content, external_id):
    response = requests.post(
        f"{BASE}/memories", headers=HEADERS,
        json={
            "title": title, "content": content,
            "source": "ARIA-Agent", "external_id": external_id,
            "tags": ["ARIA"]
        }, timeout=20
    )
    response.raise_for_status()
    return response.json()

def recall(query):
    response = requests.post(
        f"{BASE}/recall", headers=HEADERS,
        json={"query": query, "limit": 12}, timeout=20
    )
    response.raise_for_status()
    return response.json()
```

## Security and network boundary

The server binds to `127.0.0.1` by default. For remote agents, use a private VPN/network and HTTPS at the network boundary; do not expose the API directly to the public internet. Uploaded memories are stored locally in SQLite. If an AI provider is later used for enrichment, that provider call is a separate data transfer and must be disclosed to the user.
