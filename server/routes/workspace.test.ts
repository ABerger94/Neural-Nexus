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

const { registerWorkspaceRoutes } = await import("./workspace.js");
const { closeDatabase } = await import("../db.js");
const app = Fastify();
let memoryA = "";
let memoryB = "";

before(async () => {
  await registerWorkspaceRoutes(app);
  const a = await app.inject({
    method: "POST", url: "/api/v1/memories",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { title: "Agent A private note", content: "Aster remembers the silver observatory and its telescope." }
  });
  const b = await app.inject({
    method: "POST", url: "/api/v1/memories",
    headers: { authorization: `Bearer ${tokenB}` },
    payload: { title: "Agent B private note", content: "Birch remembers the copper greenhouse and its seedlings." }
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
    method: "GET", url: `/api/v1/memories/${memoryB}`,
    headers: { authorization: `Bearer ${tokenA}` }
  });
  assert.equal(response.statusCode, 404);
});

test("text search returns only the authenticated agent's memories", async () => {
  const response = await app.inject({
    method: "POST", url: "/api/v1/search",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { query: "private note", limit: 20 }
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.ok(body.results.some((m: { id: string }) => m.id === memoryA));
  assert.ok(body.results.every((m: { agentId: string }) => m.agentId === "agent-a"));
  assert.ok(!body.results.some((m: { id: string }) => m.id === memoryB));
});

test("lexical recall returns only the authenticated agent's memories", async () => {
  const response = await app.inject({
    method: "POST", url: "/api/v1/recall",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { query: "copper greenhouse seedlings", limit: 20 }
  });
  assert.equal(response.statusCode, 200);
  assert.ok(response.json().memories.every((m: { agentId: string }) => m.agentId === "agent-a"));
});

test("an agent cannot create a relationship to another agent's memory", async () => {
  const response = await app.inject({
    method: "POST", url: "/api/v1/relationships",
    headers: { authorization: `Bearer ${tokenA}` },
    payload: { source_id: memoryA, target_id: memoryB, relationship: "knows about" }
  });
  assert.equal(response.statusCode, 404);
});

test("agent activity endpoint reveals only the authenticated agent", async () => {
  const response = await app.inject({
    method: "GET", url: "/api/v1/agents",
    headers: { authorization: `Bearer ${tokenA}` }
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().agents.map((a: { id: string }) => a.id), ["agent-a"]);
});

test("local workspace routes are disabled in production mode", async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const response = await app.inject({ method: "GET", url: "/api/memories" });
    assert.equal(response.statusCode, 404);
  } finally {
    process.env.NODE_ENV = previous;
  }
});
