import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { db } from "../db.js";

type AgentRequest = FastifyRequest & { agentId?: string };

function authenticate(request: AgentRequest): string | null {
  const configured = JSON.parse(process.env.AGENT_API_KEYS ?? "{}") as Record<string, string>;
  const header = request.headers.authorization;
  const supplied = (header?.startsWith("Bearer ") ? header.slice(7) : request.headers["x-api-key"]) as string | undefined;
  if (!supplied) return null;

  for (const [agentId, secret] of Object.entries(configured)) {
    if (typeof secret !== "string" || secret.length < 32) continue;
    const a = Buffer.from(supplied);
    const b = Buffer.from(secret);
    if (a.length === b.length && timingSafeEqual(a, b)) return agentId;
  }
  return null;
}

const memoryInput = z.object({
  type: z.string().min(1).max(60).default("memory"),
  title: z.string().trim().min(1).max(300),
  content: z.string().trim().min(1).max(50_000),
  tags: z.array(z.string().max(80)).max(40).default([]),
  source: z.string().max(160).optional(),
  external_id: z.string().max(200).optional(),
  confidence: z.number().min(0).max(1).optional(),
  metadata: z.record(z.string(), z.unknown()).default({})
});

function parseJson<T>(value: string, fallback: T): T {
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

function present(row: any) {
  return {
    id: row.id, type: row.type, title: row.title, content: row.content,
    tags: parseJson<string[]>(row.tags_json, []), source: row.source,
    agentId: row.agent_id, externalId: row.external_id, confidence: row.confidence,
    metadata: parseJson<Record<string, unknown>>(row.metadata_json, {}),
    createdAt: row.created_at, updatedAt: row.updated_at
  };
}

function saveMemory(agentId: string, input: z.infer<typeof memoryInput>) {
  const now = new Date().toISOString();
  const id = randomUUID();
  const existing = input.external_id
    ? db.prepare("SELECT id FROM memories WHERE agent_id = ? AND external_id = ?").get(agentId, input.external_id) as { id: string } | undefined
    : undefined;

  if (existing) {
    db.prepare(`UPDATE memories SET type=?, title=?, content=?, tags_json=?, source=?, confidence=?, metadata_json=?, updated_at=? WHERE id=?`)
      .run(input.type, input.title, input.content, JSON.stringify(input.tags), input.source ?? agentId,
        input.confidence ?? null, JSON.stringify(input.metadata), now, existing.id);
    return { id: existing.id, created: false };
  }

  db.prepare(`INSERT INTO memories
    (id,type,title,content,tags_json,source,agent_id,external_id,confidence,metadata_json,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, input.type, input.title, input.content, JSON.stringify(input.tags), input.source ?? agentId,
      agentId, input.external_id ?? null, input.confidence ?? null, JSON.stringify(input.metadata), now, now);
  return { id, created: true };
}

export async function registerAgentRoutes(app: FastifyInstance) {
  app.addHook("preHandler", async (request, reply) => {
    if (!request.url.startsWith("/api/v1/")) return;
    const agentRequest = request as AgentRequest;
    const agentId = authenticate(agentRequest);
    if (!agentId) {
      return reply.code(401).send({ error: "unauthorized", message: "Supply a valid agent Bearer token." });
    }
    agentRequest.agentId = agentId;
  });

  // Local desktop UI read endpoint. The agent API below remains separately authenticated.
  app.get("/api/memories", async request => {
    const query = (request.query as { q?: string }).q?.trim().slice(0, 300) ?? "";
    const limit = 100;
    const pattern = `%${query}%`;
    const rows = query
      ? db.prepare(`SELECT * FROM memories WHERE title LIKE ? OR content LIKE ? OR tags_json LIKE ? ORDER BY updated_at DESC LIMIT ?`).all(pattern, pattern, pattern, limit)
      : db.prepare("SELECT * FROM memories ORDER BY updated_at DESC LIMIT ?").all(limit);
    return { memories: (rows as any[]).map(present) };
  });

  app.get("/api/v1/health", async request => ({
    ok: true, service: "Neural Nexus Agent API", version: "v1",
    agent: (request as AgentRequest).agentId
  }));

  app.post("/api/v1/memories", async (request, reply) => {
    const parsed = memoryInput.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "validation_error", details: parsed.error.flatten() });
    const result = saveMemory((request as AgentRequest).agentId!, parsed.data);
    return reply.code(result.created ? 201 : 200).send({ ok: true, memoryId: result.id, created: result.created });
  });

  app.post("/api/v1/memories/batch", async (request, reply) => {
    const schema = z.object({ memories: z.array(memoryInput).min(1).max(100) });
    const parsed = schema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "validation_error", details: parsed.error.flatten() });
    const agentId = (request as AgentRequest).agentId!;
    const results = db.transaction((items: z.infer<typeof memoryInput>[]) => items.map(item => saveMemory(agentId, item)))(parsed.data.memories);
    return { ok: true, count: results.length, results: results.map(x => ({ memoryId: x.id, created: x.created })) };
  });

  app.get("/api/v1/memories/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const row = db.prepare("SELECT * FROM memories WHERE id = ?").get(id);
    if (!row) return reply.code(404).send({ error: "not_found" });
    return { memory: present(row) };
  });

  app.patch("/api/v1/memories/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const agentId = (request as AgentRequest).agentId!;
    const row = db.prepare("SELECT * FROM memories WHERE id = ? AND agent_id = ?").get(id, agentId) as any;
    if (!row) return reply.code(404).send({ error: "not_found" });
    const patchSchema = memoryInput.partial();
    const parsed = patchSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "validation_error", details: parsed.error.flatten() });
    const merged = memoryInput.parse({
      type: row.type, title: row.title, content: row.content,
      tags: parseJson(row.tags_json, []), source: row.source,
      confidence: row.confidence ?? undefined,
      metadata: parseJson(row.metadata_json, {}), ...parsed.data
    });
    db.prepare("UPDATE memories SET type=?,title=?,content=?,tags_json=?,source=?,confidence=?,metadata_json=?,updated_at=? WHERE id=?")
      .run(merged.type, merged.title, merged.content, JSON.stringify(merged.tags), merged.source ?? agentId,
        merged.confidence ?? null, JSON.stringify(merged.metadata), new Date().toISOString(), id);
    return { ok: true, memoryId: id };
  });

  app.delete("/api/v1/memories/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const agentId = (request as AgentRequest).agentId!;
    const result = db.prepare("DELETE FROM memories WHERE id = ? AND agent_id = ?").run(id, agentId);
    if (!result.changes) return reply.code(404).send({ error: "not_found" });
    return { ok: true, deleted: id };
  });

  app.post("/api/v1/search", async request => {
    const body = z.object({ query: z.string().trim().min(1).max(500), limit: z.number().int().min(1).max(100).default(20) }).parse(request.body);
    const pattern = `%${body.query}%`;
    const rows = db.prepare(`SELECT * FROM memories WHERE title LIKE ? OR content LIKE ? OR tags_json LIKE ?
      ORDER BY updated_at DESC LIMIT ?`).all(pattern, pattern, pattern, body.limit) as any[];
    return { query: body.query, count: rows.length, results: rows.map(present) };
  });

  app.post("/api/v1/recall", async request => {
    const body = z.object({ query: z.string().trim().min(1).max(1000), project: z.string().max(100).optional(), limit: z.number().int().min(1).max(40).default(12) }).parse(request.body);
    const terms = body.query.toLowerCase().split(/\W+/).filter(x => x.length > 2).slice(0, 15);
    const rows = db.prepare("SELECT * FROM memories ORDER BY updated_at DESC LIMIT 2000").all() as any[];
    const ranked = rows.map(row => {
      const haystack = `${row.title} ${row.content} ${row.tags_json} ${row.metadata_json}`.toLowerCase();
      const score = terms.reduce((sum, term) => sum + (haystack.split(term).length - 1), 0)
        + (body.project && haystack.includes(body.project.toLowerCase()) ? 5 : 0);
      return { row, score };
    }).filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, body.limit);
    const ids = ranked.map(x => x.row.id);
    const relationships = ids.length
      ? db.prepare(`SELECT * FROM relationships WHERE source_id IN (${ids.map(() => "?").join(",")}) OR target_id IN (${ids.map(() => "?").join(",")}) LIMIT 100`).all(...ids, ...ids)
      : [];
    return {
      query: body.query,
      memories: ranked.map(x => ({ ...present(x.row), relevance: x.score })),
      relationships
    };
  });

  app.post("/api/v1/relationships", async (request, reply) => {
    const body = z.object({
      source_id: z.string().uuid(), target_id: z.string().uuid(),
      relationship: z.string().trim().min(1).max(100).default("related to")
    }).refine(x => x.source_id !== x.target_id, "A memory cannot relate to itself").safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "validation_error", details: body.error.flatten() });
    const exists = db.prepare("SELECT COUNT(*) AS count FROM memories WHERE id IN (?,?)").get(body.data.source_id, body.data.target_id) as { count: number };
    if (exists.count !== 2) return reply.code(404).send({ error: "memory_not_found" });
    const id = randomUUID();
    db.prepare("INSERT INTO relationships (id,source_id,target_id,relationship,created_by,status,created_at) VALUES (?,?,?,?,?,'suggested',?)")
      .run(id, body.data.source_id, body.data.target_id, body.data.relationship, (request as AgentRequest).agentId!, new Date().toISOString());
    return reply.code(201).send({ ok: true, relationshipId: id, status: "suggested" });
  });

  app.get("/api/v1/agents", async () => ({
    agents: db.prepare("SELECT agent_id AS id, COUNT(*) AS memoryCount, MAX(updated_at) AS lastActive FROM memories GROUP BY agent_id ORDER BY lastActive DESC").all()
  }));
}
