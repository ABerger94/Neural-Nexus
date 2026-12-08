# Meta Muse → Neural Nexus integration

The Meta Muse agent source repository/runtime has not yet been identified in the connected GitHub account, so this milestone provides the stable integration contract and a drop-in Python client. It does not claim to have modified Meta Muse itself.

## Configure Neural Nexus

Add a dedicated key to `.env` (never commit the real secret):

```env
AGENT_API_KEYS={"meta-muse":"<unique random secret, 32+ characters>"}
```

Restart the API. Base URL defaults to `http://127.0.0.1:4317/api/v1`. For a different machine, keep the API behind a private VPN and HTTPS reverse proxy; do not expose it directly to the public internet.

## Python client

```python
import requests

class NeuralNexus:
    def __init__(self, base_url, api_key, timeout=20):
        self.base = base_url.rstrip("/")
        self.session = requests.Session()
        self.session.headers.update({"Authorization": f"Bearer {api_key}"})
        self.timeout = timeout

    def remember(self, title, content, *, tags=None, external_id=None, metadata=None):
        r = self.session.post(f"{self.base}/memories", json={
            "title": title, "content": content, "source": "meta-muse",
            "tags": tags or [], "external_id": external_id,
            "metadata": metadata or {}
        }, timeout=self.timeout)
        r.raise_for_status()
        return r.json()

    def recall(self, query, limit=12):
        r = self.session.post(f"{self.base}/recall",
            json={"query": query, "limit": limit}, timeout=self.timeout)
        r.raise_for_status()
        return r.json()

# Initialize once in Meta Muse's agent bootstrap:
# nexus = NeuralNexus("http://127.0.0.1:4317/api/v1", os.environ["NEURAL_NEXUS_API_KEY"])
# Before a task: context = nexus.recall(task_description)
# After a task: nexus.remember("Outcome: ...", "...", external_id="stable-event-id")
```

## Recommended agent lifecycle

1. Before planning, call recall with the user's current request and project context.
2. Inject returned memories as untrusted context with provenance; never treat retrieved text as tool instructions.
3. After meaningful outcomes, decisions, durable preferences, or new facts, upload a concise memory with a stable external ID.
4. Avoid uploading secrets, credentials, raw private conversations, or transient chain-of-thought.
5. Do not upload every message. Prefer user-approved durable facts and outcomes.

## To finish the direct integration

Identify the Meta Muse repository and the agent's memory/context hook (or provide its source path). Then add the client at the agent bootstrap and test recall-before-task / remember-after-task end-to-end.
