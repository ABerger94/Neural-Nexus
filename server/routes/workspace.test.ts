import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "neural-nexus-test-"));
process.env.DATABASE_PATH = path.join(tempDir, "test.sqlite");
process.env.NODE_ENV = "test";
const tokenA = "agent-a-test-token-0123456789-abcdefghijkl";
const tokenB = "agent-b-test-token-0123456789-abcdefghijkl";
process.env.AGENT_API_KEYS = JSON.stringify({ "agent-a": tokenA, "agent-b": tokenB });

const { registerWorkspaceRoutes, loadAgentKeys } = await import("./workspace.js");
const { closeDatabase, db } = await import("../db.js");
const app = Fastify();
let memoryA = "";
let memoryB = "";

before(async () => {
  await registerWorkspaceRoutes(app);
  const a = await app.inject({
    method: "POST",
    url: "/api/v1/memories",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { title: "Agent A private note", content: "Aster remembers the silver observatory and its telescope." },
  });
  const b = await app.inject({
    method: "POST",
    url: "/api/v1/memories",
    headers: { authorization: `Bearer ${tokenB}` },
    payload: { title: "Agent B private note", content: "Birch remembers the copper greenhouse and its seedlings." },
  });
  assert.equal(a.statusCode, 201);
  assert.equal(b.statusCode, 201);
  memoryA = a.json().memoryId;
  memoryB = b.json().memoryId;
});

after(async () => {
  await app.close();
  closeDatabase();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("an agent cannot fetch another agent's memory by ID", async () => {
  const response = await app.inject({
    method: "GET",
    url: `/api/v1/memories/${memoryB}`,
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assert.equal(response.statusCode, 404);
});

test("agent amendments require owner approval and preserve version history", async () => {
  const proposed = await app.inject({
    method: "PATCH",
    url: `/api/v1/memories/${memoryA}`,
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { title: "Agent A corrected title" },
  });
  assert.equal(proposed.statusCode, 202);
  assert.equal(proposed.json().status, "pending_review");
  const retry = await app.inject({
    method: "PATCH",
    url: `/api/v1/memories/${memoryA}`,
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { title: "Agent A corrected title" },
  });
  assert.equal(retry.statusCode, 202);
  assert.equal(retry.json().amendmentId, proposed.json().amendmentId);
  const unchanged = await app.inject({
    method: "GET",
    url: `/api/v1/memories/${memoryA}`,
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assert.equal(unchanged.json().memory.title, "Agent A private note");
  const previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
  try {
    const review = await app.inject({
      method: "POST",
      url: `/api/amendments/${proposed.json().amendmentId}/review`,
      payload: { status: "approved" },
    });
    assert.equal(review.statusCode, 200);
    const updated = await app.inject({
      method: "GET",
      url: `/api/v1/memories/${memoryA}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    assert.equal(updated.json().memory.title, "Agent A corrected title");
    const history = await app.inject({ method: "GET", url: `/api/memories/${memoryA}/versions` });
    assert.equal(history.statusCode, 200);
    assert.ok(history.json().versions.length >= 2);
    const approvedVersion = history.json().versions.find((v: any) => v.changeType === "approved_amendment");
    assert.equal(approvedVersion.changes.title.from, "Agent A private note");
    assert.equal(approvedVersion.changes.title.to, "Agent A corrected title");
  } finally {
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
});

test("competing agent amendments are flagged as conflicts", async () => {
  const first = await app.inject({
    method: "PATCH",
    url: `/api/v1/memories/${memoryA}`,
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { title: "Proposal one" },
  });
  const second = await app.inject({
    method: "PATCH",
    url: `/api/v1/memories/${memoryA}`,
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { title: "Proposal two" },
  });
  assert.equal(first.statusCode, 202);
  assert.equal(second.statusCode, 202);
  assert.equal(second.json().conflictDetected, true);
});

test("only owner-shared memories can receive proposals from multiple agents", async () => {
  const agentCreated = await app.inject({
    method: "POST",
    url: "/api/v1/memories",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: {
      title: "Agent private by default",
      content: "This record must remain private.",
      metadata: { shared: true },
    },
  });
  assert.equal(agentCreated.statusCode, 201);
  const privateToB = await app.inject({
    method: "GET",
    url: `/api/v1/memories/${agentCreated.json().memoryId}`,
    headers: { authorization: `Bearer ${tokenB}` },
  });
  assert.equal(privateToB.statusCode, 404);

  const previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
  let sharedId = "";
  try {
    const created = await app.inject({
      method: "POST",
      url: "/api/memories",
      payload: {
        title: "Shared project fact",
        content: "The shared project uses a blue deployment environment.",
        metadata: { shared: true },
      },
    });
    assert.equal(created.statusCode, 201);
    sharedId = created.json().memoryId;
  } finally {
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
  const visibleToB = await app.inject({
    method: "GET",
    url: `/api/v1/memories/${sharedId}`,
    headers: { authorization: `Bearer ${tokenB}` },
  });
  assert.equal(visibleToB.statusCode, 200);
  const agentDelete = await app.inject({
    method: "DELETE",
    url: `/api/v1/memories/${sharedId}`,
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assert.equal(agentDelete.statusCode, 403);
  const proposalB = await app.inject({
    method: "PATCH",
    url: `/api/v1/memories/${sharedId}`,
    headers: { authorization: `Bearer ${tokenB}` },
    payload: { title: "Shared fact amended by B" },
  });
  const proposalA = await app.inject({
    method: "PATCH",
    url: `/api/v1/memories/${sharedId}`,
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { title: "Shared fact amended by A" },
  });
  assert.equal(proposalB.statusCode, 202);
  assert.equal(proposalA.statusCode, 202);
  assert.equal(proposalA.json().conflictDetected, true);
});

test("text search returns only the authenticated agent's memories", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/search",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { query: "Aster", limit: 20 },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.ok(body.results.some((m: { id: string }) => m.id === memoryA));
  assert.ok(body.results.every((m: { agentId: string }) => m.agentId === "agent-a"));
  assert.ok(!body.results.some((m: { id: string }) => m.id === memoryB));
});

test("lexical recall returns only the authenticated agent's memories", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/recall",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { query: "copper greenhouse seedlings", limit: 20 },
  });
  assert.equal(response.statusCode, 200);
  assert.ok(response.json().memories.every((m: { agentId: string }) => m.agentId === "agent-a"));
});

test("an agent cannot create a relationship to another agent's memory", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/relationships",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { source_id: memoryA, target_id: memoryB, relationship: "knows about" },
  });
  assert.equal(response.statusCode, 404);
});

test("agent activity endpoint reveals only the authenticated agent", async () => {
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/agents",
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(
    response.json().agents.map((a: { id: string }) => a.id),
    ["agent-a"],
  );
});

test("local workspace routes require explicit opt-in", async () => {
  const previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  try {
    const blocked = await app.inject({ method: "GET", url: "/api/memories" });
    assert.equal(blocked.statusCode, 404);
    process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
    const allowed = await app.inject({ method: "GET", url: "/api/memories" });
    assert.equal(allowed.statusCode, 200);
  } finally {
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
});

test("archiving preserves history and restoration reactivates the memory", async () => {
  const previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
  try {
    const archived = await app.inject({ method: "DELETE", url: `/api/memories/${memoryA}` });
    assert.equal(archived.statusCode, 200);
    assert.equal(archived.json().archived, true);
    const hidden = await app.inject({
      method: "POST",
      url: "/api/v1/search",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { query: "Aster observatory", limit: 20 },
    });
    assert.ok(!hidden.json().results.some((m: { id: string }) => m.id === memoryA));
    const restored = await app.inject({ method: "POST", url: `/api/memories/${memoryA}/restore` });
    assert.equal(restored.statusCode, 200);
    const memory = await app.inject({
      method: "GET",
      url: `/api/v1/memories/${memoryA}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    assert.equal(memory.json().memory.status, "active");
    const history = await app.inject({ method: "GET", url: `/api/memories/${memoryA}/versions` });
    assert.ok(history.json().versions.some((v: { changeType: string }) => v.changeType === "archived"));
    assert.ok(history.json().versions.some((v: { changeType: string }) => v.changeType === "restored"));
  } finally {
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
});

test("extraction approval is idempotent", async () => {
  const previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
  try {
    const jobId = "test-job-approve-once";
    const result = {
      memories: [
        {
          type: "fact",
          title: "Idempotency probe memory",
          content: "Approving twice must not duplicate this.",
          tags: [],
          confidence: 0.9,
        },
      ],
      relationships: [],
    };
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO extraction_jobs(id,source_agent,source_ref,input_text,status,result_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
    ).run(jobId, "agent-a", null, "probe", "review", JSON.stringify(result), now, now);
    const first = await app.inject({
      method: "POST",
      url: `/api/extract/${jobId}/approve`,
      payload: {
        candidates: [
          {
            sourceIndex: 0,
            type: "fact",
            title: "Idempotency probe memory",
            content: "Approving twice must not duplicate this.",
            tags: [],
            confidence: 0.9,
          },
        ],
      },
    });
    assert.equal(first.statusCode, 200);
    assert.equal(first.json().created, 1);
    const second = await app.inject({ method: "POST", url: `/api/extract/${jobId}/approve` });
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().alreadyApproved, true);
    const count = (db.prepare("SELECT COUNT(*) n FROM memories WHERE title=?").get("Idempotency probe memory") as any)
      .n;
    assert.equal(count, 1);
  } finally {
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
});

test("semantic recall ignores other embedding models and low scores", async () => {
  const prev = {
    p: process.env.AI_EMBEDDING_PROVIDER,
    k: process.env.GEMINI_API_KEY,
    m: process.env.GEMINI_EMBEDDING_MODEL,
  };
  const prevFetch = globalThis.fetch;
  process.env.AI_EMBEDDING_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_EMBEDDING_MODEL = "model-active";
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ embedding: { values: [1, 0, 0] } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  try {
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/memories",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { title: "Orthogonal probe", content: "A memory whose stored vector points elsewhere." },
    });
    assert.equal(created.statusCode, 201);
    const probeId = created.json().memoryId;
    const now = new Date().toISOString();
    const ins = db.prepare(
      "INSERT INTO embedding_cache(memory_id,provider,model,vector_json,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(memory_id) DO UPDATE SET provider=excluded.provider,model=excluded.model,vector_json=excluded.vector_json,updated_at=excluded.updated_at",
    );
    ins.run(memoryA, "gemini", "model-stale", JSON.stringify([1, 0, 0]), now);
    ins.run(probeId, "gemini", "model-active", JSON.stringify([0, 1, 0]), now);
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/recall",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { query: "zqxjkvb wqjkz" },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.mode, "keyword");
    assert.equal(body.memories.length, 0);
  } finally {
    globalThis.fetch = prevFetch;
    if (prev.p === undefined) delete process.env.AI_EMBEDDING_PROVIDER;
    else process.env.AI_EMBEDDING_PROVIDER = prev.p;
    if (prev.k === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prev.k;
    if (prev.m === undefined) delete process.env.GEMINI_EMBEDDING_MODEL;
    else process.env.GEMINI_EMBEDDING_MODEL = prev.m;
  }
});

test("extraction reports missing chat configuration as an actionable service error", async () => {
  const names = [
    "AI_CHAT_PROVIDER",
    "OPENROUTER_API_KEY",
    "OPENROUTER_CHAT_MODEL",
    "GEMINI_API_KEY",
    "GEMINI_CHAT_MODEL",
  ];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const previousWorkspaceFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  try {
    process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
    for (const name of names) delete process.env[name];
    const response = await app.inject({
      method: "POST",
      url: "/api/extract",
      payload: { text: "A sufficiently long source text to exercise extraction configuration handling." },
    });
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().error, "ai_not_configured");
    assert.match(response.json().message, /OpenRouter or Gemini chat API key and chat model/);
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name]!;
    }
    if (previousWorkspaceFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousWorkspaceFlag;
  }
});

test("extraction falls back from OpenRouter to Gemini and persists review candidates", async () => {
  const names = [
    "AI_CHAT_PROVIDER",
    "OPENROUTER_API_KEY",
    "OPENROUTER_CHAT_MODEL",
    "GEMINI_API_KEY",
    "GEMINI_CHAT_MODEL",
  ];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const previousWorkspaceFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  const previousFetch = globalThis.fetch;
  let openRouterCalls = 0;
  let geminiCalls = 0;
  try {
    process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
    process.env.AI_CHAT_PROVIDER = "openrouter";
    process.env.OPENROUTER_API_KEY = "test-openrouter-key";
    process.env.OPENROUTER_CHAT_MODEL = "test-chat-model";
    process.env.GEMINI_API_KEY = "test-gemini-key";
    process.env.GEMINI_CHAT_MODEL = "test-gemini-model";
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("openrouter.ai")) {
        openRouterCalls++;
        return new Response("provider unavailable", { status: 503 });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        geminiCalls++;
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        memories: [
                          {
                            type: "decision",
                            title: "Extraction fallback decision",
                            content: "The fallback provider successfully extracted this durable decision.",
                            tags: ["test"],
                            confidence: 0.95,
                          },
                        ],
                        relationships: [],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error("Unexpected provider URL: " + url);
    };
    const source =
      "Meeting notes: The team decided to retain SQLite for the initial Neural Nexus deployment and revisit migration only when measured scale requires it.";
    const response = await app.inject({
      method: "POST",
      url: "/api/extract",
      payload: { text: source, source: "fallback-test" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(openRouterCalls, 1);
    assert.equal(geminiCalls, 1);
    assert.equal(response.json().memories.length, 1);
    assert.equal(response.json().memories[0].title, "Extraction fallback decision");
    const job = db
      .prepare("SELECT status,input_text,result_json FROM extraction_jobs WHERE id=?")
      .get(response.json().jobId) as any;
    assert.equal(job.status, "review");
    assert.equal(job.input_text, source);
    assert.equal(JSON.parse(job.result_json).memories[0].title, "Extraction fallback decision");
  } finally {
    globalThis.fetch = previousFetch;
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name]!;
    }
    if (previousWorkspaceFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousWorkspaceFlag;
  }
});

test("extraction review saves only selected edited candidates and keeps relationship indexes stable", async () => {
  const previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
  try {
    const jobId = "test-job-selective-review";
    const result = {
      memories: [
        {
          type: "fact",
          title: "Candidate to exclude",
          content: "This candidate should not be saved.",
          tags: [],
          confidence: 0.8,
        },
        {
          type: "decision",
          title: "Original decision title",
          content: "Original decision content.",
          tags: ["original"],
          confidence: 0.9,
        },
      ],
      relationships: [{ from: 0, to: 1, label: "related to", confidence: 0.85 }],
    };
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO extraction_jobs(id,source_agent,source_ref,input_text,status,result_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
    ).run(jobId, "manual", null, "source text for selective review", "review", JSON.stringify(result), now, now);
    const response = await app.inject({
      method: "POST",
      url: `/api/extract/${jobId}/approve`,
      payload: {
        candidates: [
          {
            sourceIndex: 1,
            type: "decision",
            title: "Edited approved title",
            content: "Edited content approved by the user.",
            tags: ["edited", "approved"],
            confidence: 0.95,
          },
        ],
      },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().created, 1);
    assert.equal(response.json().rejected, 1);
    assert.equal(response.json().relationships, 0);
    const saved = db
      .prepare("SELECT title,content,tags_json FROM memories WHERE title=?")
      .get("Edited approved title") as any;
    assert.ok(saved);
    assert.equal(saved.content, "Edited content approved by the user.");
    assert.deepEqual(JSON.parse(saved.tags_json), ["edited", "approved"]);
    assert.equal((db.prepare("SELECT COUNT(*) n FROM memories WHERE title=?").get("Candidate to exclude") as any).n, 0);
  } finally {
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
});

test("an extraction review job can be rejected without saving candidates", async () => {
  const previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
  try {
    const jobId = "test-job-reject-review";
    const result = {
      memories: [
        {
          type: "fact",
          title: "Rejected candidate",
          content: "This must never become a memory.",
          tags: [],
          confidence: 0.9,
        },
      ],
      relationships: [],
    };
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO extraction_jobs(id,source_agent,source_ref,input_text,status,result_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
    ).run(jobId, "manual", null, "source text for rejection", "review", JSON.stringify(result), now, now);
    const response = await app.inject({ method: "POST", url: `/api/extract/${jobId}/reject` });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().rejected, true);
    assert.equal((db.prepare("SELECT status FROM extraction_jobs WHERE id=?").get(jobId) as any).status, "rejected");
    assert.equal((db.prepare("SELECT COUNT(*) n FROM memories WHERE title=?").get("Rejected candidate") as any).n, 0);
  } finally {
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
});

test("hybrid search uses full-text keyword ranking and enforces agent visibility", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/search",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { query: "silver observatory telescope", limit: 10 },
  });
  assert.equal(response.statusCode, 200);
  assert.ok(["keyword", "hybrid", "semantic"].includes(response.json().mode));
  assert.ok(response.json().results.some((memory: any) => memory.id === memoryA));
  assert.ok(!response.json().results.some((memory: any) => memory.id === memoryB));
  assert.equal(typeof response.json().results[0].relevance, "number");
});

test("FTS index follows memory title and content amendments", async () => {
  const previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
  try {
    const updated = await app.inject({
      method: "PATCH",
      url: `/api/memories/${memoryA}`,
      payload: {
        title: "Updated observatory reference",
        content: "The telescope is now stored in the observatory archive.",
      },
    });
    assert.equal(updated.statusCode, 200);
    const search = await app.inject({
      method: "POST",
      url: "/api/v1/search",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { query: "observatory archive", limit: 10 },
    });
    assert.equal(search.statusCode, 200);
    assert.ok(search.json().results.some((memory: any) => memory.id === memoryA));
    const stale = await app.inject({
      method: "POST",
      url: "/api/v1/search",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { query: "silver Aster", limit: 10 },
    });
    assert.ok(!stale.json().results.some((memory: any) => memory.id === memoryA));
  } finally {
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
});

test("duplicate detection identifies exact content matches without changing either memory", async () => {
  const previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
  try {
    const content = "The Neural Nexus project uses SQLite as its initial persistent memory database.";
    const first = await app.inject({
      method: "POST",
      url: "/api/memories",
      payload: { title: "Database decision", content },
    });
    const second = await app.inject({
      method: "POST",
      url: "/api/memories",
      payload: { title: "Storage architecture", content },
    });
    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 201);
    const response = await app.inject({ method: "GET", url: "/api/duplicates" });
    assert.equal(response.statusCode, 200);
    assert.ok(
      response
        .json()
        .pairs.some(
          (pair: any) =>
            pair.kind === "exact" &&
            [pair.left.id, pair.right.id].includes(first.json().memoryId) &&
            [pair.left.id, pair.right.id].includes(second.json().memoryId),
        ),
    );
    const unchanged = await app.inject({ method: "GET", url: "/api/memories?q=Database" });
    assert.ok(unchanged.json().memories.some((m: any) => m.id === first.json().memoryId && m.status === "active"));
    assert.ok(unchanged.json().memories.some((m: any) => m.id === second.json().memoryId && m.status === "active"));
  } finally {
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
});

test("duplicate detection reports near matches above the configured threshold", async () => {
  const previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
  try {
    const first = await app.inject({
      method: "POST",
      url: "/api/memories",
      payload: {
        title: "Neural Nexus database strategy",
        content:
          "Neural Nexus stores durable project memories in a SQLite database with persistent local storage and searchable records.",
      },
    });
    const second = await app.inject({
      method: "POST",
      url: "/api/memories",
      payload: {
        title: "Neural Nexus storage strategy",
        content:
          "Neural Nexus stores durable project memories in a SQLite database with persistent local storage and searchable records for agents.",
      },
    });
    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 201);
    const response = await app.inject({ method: "GET", url: "/api/duplicates?threshold=0.7" });
    assert.equal(response.statusCode, 200);
    assert.ok(
      response
        .json()
        .pairs.some(
          (pair: any) =>
            pair.kind === "near" &&
            pair.score >= 0.7 &&
            [pair.left.id, pair.right.id].includes(first.json().memoryId) &&
            [pair.left.id, pair.right.id].includes(second.json().memoryId),
        ),
    );
  } finally {
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
});

test("search relevance evaluation reports precision, recall, MRR, and nDCG", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/search/evaluate",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { k: 5, cases: [{ query: "silver observatory telescope", relevantIds: [memoryA] }] },
  });
  assert.equal(response.statusCode, 200);
  const summary = response.json().summary;
  assert.equal(summary.queries, 1);
  assert.ok(summary.meanPrecisionAtK >= 0 && summary.meanPrecisionAtK <= 1);
  assert.ok(summary.meanRecallAtK >= 0 && summary.meanRecallAtK <= 1);
  assert.ok(summary.meanReciprocalRank >= 0 && summary.meanReciprocalRank <= 1);
  assert.ok(summary.meanNdcgAtK >= 0 && summary.meanNdcgAtK <= 1);
});

test("search relevance evaluation rejects empty or malformed benchmark cases", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/search/evaluate",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { cases: [] },
  });
  assert.equal(response.statusCode, 400);
});

test("extraction provider failures are persisted for diagnostics without exposing API keys", async () => {
  const names = [
    "AI_CHAT_PROVIDER",
    "OPENROUTER_API_KEY",
    "OPENROUTER_CHAT_MODEL",
    "GEMINI_API_KEY",
    "GEMINI_CHAT_MODEL",
  ];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]])),
    previousFetch = globalThis.fetch,
    previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  try {
    process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
    process.env.AI_CHAT_PROVIDER = "openrouter";
    process.env.OPENROUTER_API_KEY = "diagnostic-test-secret";
    process.env.OPENROUTER_CHAT_MODEL = "test-model";
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_CHAT_MODEL;
    globalThis.fetch = async () => new Response("provider unavailable", { status: 503 });
    const failed = await app.inject({
      method: "POST",
      url: "/api/extract",
      payload: { text: "The team decided to retain SQLite as the durable memory store.", source: "diagnostic-test" },
    });
    assert.equal(failed.statusCode, 502);
    const diagnostics = await app.inject({ method: "GET", url: "/api/diagnostics" });
    assert.equal(diagnostics.statusCode, 200);
    assert.ok(
      diagnostics
        .json()
        .extractions.recent.some((job: any) => job.status === "failed" && String(job.error).includes("HTTP 503")),
    );
    assert.ok(diagnostics.json().providers.recentEvents.some((event: any) => event.kind === "chat" && !event.ok));
    assert.ok(!JSON.stringify(diagnostics.json()).includes("diagnostic-test-secret"));
  } finally {
    globalThis.fetch = previousFetch;
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name]!;
    }
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
});

test("entity resolution canonicalizes names and aliases within an agent scope", async () => {
  const created = await app.inject({
    method: "POST",
    url: "/api/v1/entities",
    headers: { authorization: "Bearer " + tokenA },
    payload: { name: "Neural Nexus", type: "project", aliases: ["Nexus"] },
  });
  assert.equal(created.statusCode, 201);
  const repeated = await app.inject({
    method: "POST",
    url: "/api/v1/entities",
    headers: { authorization: "Bearer " + tokenA },
    payload: { name: " neural   nexus ", type: "project" },
  });
  assert.equal(repeated.statusCode, 200);
  assert.equal(repeated.json().entity.id, created.json().entity.id);
  const alias = await app.inject({
    method: "POST",
    url: "/api/v1/entities",
    headers: { authorization: "Bearer " + tokenA },
    payload: { name: "Nexus", type: "project" },
  });
  assert.equal(alias.json().entity.id, created.json().entity.id);
  const denied = await app.inject({
    method: "GET",
    url: "/api/v1/entities/" + created.json().entity.id,
    headers: { authorization: "Bearer " + tokenB },
  });
  assert.equal(denied.statusCode, 404);
});

test("memory entity links enforce memory and entity ownership", async () => {
  const entity = await app.inject({
    method: "POST",
    url: "/api/v1/entities",
    headers: { authorization: "Bearer " + tokenA },
    payload: { name: "Silver Observatory", type: "place" },
  });
  const linked = await app.inject({
    method: "POST",
    url: "/api/v1/memories/" + memoryA + "/entities",
    headers: { authorization: "Bearer " + tokenA },
    payload: { entityId: entity.json().entity.id, mention: "silver observatory", role: "location" },
  });
  assert.equal(linked.statusCode, 201);
  const listed = await app.inject({
    method: "GET",
    url: "/api/v1/memories/" + memoryA + "/entities",
    headers: { authorization: "Bearer " + tokenA },
  });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().entities[0].name, "Silver Observatory");
  const denied = await app.inject({
    method: "GET",
    url: "/api/v1/memories/" + memoryA + "/entities",
    headers: { authorization: "Bearer " + tokenB },
  });
  assert.equal(denied.statusCode, 404);
});

test("health check responds when local workspace routes are disabled", async () => {
  const previousFlag = process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  try {
    const health = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(health.statusCode, 200);
    assert.equal(health.json().ok, true);
    const blocked = await app.inject({ method: "GET", url: "/api/healthz" });
    assert.equal(blocked.statusCode, 404);
  } finally {
    if (previousFlag === undefined) delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
    else process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = previousFlag;
  }
});

test("search finds memories written in non-Latin scripts", async () => {
  const created = await app.inject({
    method: "POST",
    url: "/api/v1/memories",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { title: "Travel note", content: "Встреча в Москва назначена на пятницу." },
  });
  assert.equal(created.statusCode, 201);
  const search = await app.inject({
    method: "POST",
    url: "/api/v1/search",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { query: "москва", limit: 10 },
  });
  assert.equal(search.statusCode, 200);
  assert.ok(search.json().results.some((memory: any) => memory.id === created.json().memoryId));
});

test("phrase matching ignores extra whitespace in the query", async () => {
  const created = await app.inject({
    method: "POST",
    url: "/api/v1/memories",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { title: "Lab notebook", content: "Results from the quantum lattice experiment were promising." },
  });
  assert.equal(created.statusCode, 201);
  const search = await app.inject({
    method: "POST",
    url: "/api/v1/search",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { query: "quantum   lattice\n experiment", limit: 10 },
  });
  assert.equal(search.statusCode, 200);
  const hit = search.json().results.find((memory: any) => memory.id === created.json().memoryId);
  assert.ok(hit);
  assert.ok(hit.relevance >= 0.12, `expected phrase bonus, got relevance ${hit.relevance}`);
});

test("agent key configuration is validated up front", () => {
  assert.equal(loadAgentKeys("").size, 0);
  assert.equal(loadAgentKeys(JSON.stringify({ a: "x".repeat(32) })).size, 1);
  assert.throws(() => loadAgentKeys("{not json"), /JSON object/);
  assert.throws(() => loadAgentKeys("[]"), /JSON object/);
  assert.throws(() => loadAgentKeys(JSON.stringify({ a: "short" })), /at least 32/);
  assert.equal(loadAgentKeys(JSON.stringify({ a: "REPLACE_WITH_A_LONG_RANDOM_SECRET" })).size, 0);
});
