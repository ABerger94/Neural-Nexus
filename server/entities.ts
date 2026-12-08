import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "./db.js";

export function normalizeEntityName(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

type EntityInput = { name: string; type: string; description?: string; aliases?: string[]; confidence?: number };
export function resolveOrCreateEntity(agentId: string, input: EntityInput) {
  const name = input.name.trim().slice(0, 240);
  const entityType = input.type.trim().toLocaleLowerCase().slice(0, 60);
  const normalized = normalizeEntityName(name);
  if (!normalized || !entityType) throw new Error("Entity name and type are required.");
  const existing = db
    .prepare(
      "SELECT e.* FROM entities e LEFT JOIN entity_aliases a ON a.entity_id=e.id WHERE e.agent_id=? AND e.entity_type=? AND (e.normalized_name=? OR a.normalized_alias=?) LIMIT 1",
    )
    .get(agentId, entityType, normalized, normalized) as any;
  const now = new Date().toISOString();
  let id: string;
  let created = false;
  if (existing) {
    id = existing.id;
    if (!existing.description && input.description)
      db.prepare("UPDATE entities SET description=?,updated_at=? WHERE id=?").run(
        input.description.slice(0, 2000),
        now,
        id,
      );
  } else {
    id = randomUUID();
    db.prepare(
      "INSERT INTO entities(id,agent_id,entity_type,canonical_name,normalized_name,description,confidence,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'active',?,?)",
    ).run(
      id,
      agentId,
      entityType,
      name,
      normalized,
      input.description?.slice(0, 2000) ?? null,
      Math.max(0, Math.min(1, input.confidence ?? 0.8)),
      now,
      now,
    );
    created = true;
  }
  for (const alias of (input.aliases ?? [])
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 20)) {
    const aliasNormalized = normalizeEntityName(alias);
    if (!aliasNormalized || aliasNormalized === normalized) continue;
    const collision = db
      .prepare("SELECT entity_id FROM entity_aliases WHERE agent_id=? AND entity_type=? AND normalized_alias=?")
      .get(agentId, entityType, aliasNormalized) as any;
    if (collision && collision.entity_id !== id) continue;
    db.prepare(
      "INSERT OR IGNORE INTO entity_aliases(id,agent_id,entity_type,entity_id,alias,normalized_alias,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(randomUUID(), agentId, entityType, id, alias.slice(0, 240), aliasNormalized, now);
  }
  return { id, created };
}

export function linkMemoryEntity(
  memoryId: string,
  entityId: string,
  mentionText: string,
  role = "mentioned",
  confidence = 0.8,
  extractionJobId?: string,
) {
  db.prepare(
    "INSERT OR IGNORE INTO memory_entities(id,memory_id,entity_id,mention_text,role,confidence,extraction_job_id,created_at) VALUES(?,?,?,?,?,?,?,?)",
  ).run(
    randomUUID(),
    memoryId,
    entityId,
    mentionText.slice(0, 240),
    role.slice(0, 80),
    Math.max(0, Math.min(1, confidence)),
    extractionJobId ?? null,
    new Date().toISOString(),
  );
}

const entityView = (row: any) => ({
  id: row.id,
  type: row.entity_type,
  name: row.canonical_name,
  description: row.description,
  confidence: row.confidence,
  status: row.status,
  aliases: row.aliases ?? [],
  memoryCount: row.memory_count ?? 0,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export async function registerEntityRoutes(app: FastifyInstance) {
  const entityInput = z.object({
    name: z.string().trim().min(1).max(240),
    type: z.string().trim().min(1).max(60),
    description: z.string().max(2000).optional(),
    aliases: z.array(z.string().trim().min(1).max(240)).max(20).default([]),
    confidence: z.number().min(0).max(1).optional(),
  });
  app.get("/api/v1/entities", async (req, reply) => {
    const agent = (req as any).agentId as string;
    const query = z
      .object({
        q: z.string().max(200).optional(),
        type: z.string().max(60).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
      })
      .safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: "validation_error" });
    const clauses = ["e.agent_id=?", "e.status='active'"],
      params: any[] = [agent];
    if (query.data.q) {
      clauses.push(
        "(e.canonical_name LIKE ? OR e.description LIKE ? OR EXISTS(SELECT 1 FROM entity_aliases a WHERE a.entity_id=e.id AND a.alias LIKE ?))",
      );
      const p = "%" + query.data.q + "%";
      params.push(p, p, p);
    }
    if (query.data.type) {
      clauses.push("e.entity_type=?");
      params.push(query.data.type.toLocaleLowerCase());
    }
    params.push(query.data.limit);
    const rows = db
      .prepare(
        "SELECT e.*,COUNT(DISTINCT me.memory_id) memory_count FROM entities e LEFT JOIN memory_entities me ON me.entity_id=e.id WHERE " +
          clauses.join(" AND ") +
          " GROUP BY e.id ORDER BY e.updated_at DESC LIMIT ?",
      )
      .all(...params) as any[];
    return {
      entities: rows.map((row) => {
        row.aliases = (
          db.prepare("SELECT alias FROM entity_aliases WHERE entity_id=? ORDER BY alias").all(row.id) as any[]
        ).map((x) => x.alias);
        return entityView(row);
      }),
    };
  });
  app.post("/api/v1/entities", async (req, reply) => {
    const agent = (req as any).agentId as string,
      parsed = entityInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "validation_error", details: parsed.error.flatten() });
    const entity = resolveOrCreateEntity(agent, parsed.data),
      row = db.prepare("SELECT * FROM entities WHERE id=?").get(entity.id) as any;
    row.aliases = (
      db.prepare("SELECT alias FROM entity_aliases WHERE entity_id=? ORDER BY alias").all(entity.id) as any[]
    ).map((x) => x.alias);
    return reply.code(entity.created ? 201 : 200).send({ ok: true, created: entity.created, entity: entityView(row) });
  });
  app.get("/api/v1/entities/:id", async (req, reply) => {
    const agent = (req as any).agentId as string,
      { id } = req.params as { id: string };
    const row = db
      .prepare(
        "SELECT e.*,COUNT(DISTINCT me.memory_id) memory_count FROM entities e LEFT JOIN memory_entities me ON me.entity_id=e.id WHERE e.id=? AND e.agent_id=? GROUP BY e.id",
      )
      .get(id, agent) as any;
    if (!row) return reply.code(404).send({ error: "not_found" });
    row.aliases = (
      db.prepare("SELECT alias FROM entity_aliases WHERE entity_id=? ORDER BY alias").all(id) as any[]
    ).map((x) => x.alias);
    const memories = db
      .prepare(
        "SELECT m.id,m.title,m.type,me.mention_text mention,me.role,me.confidence FROM memory_entities me JOIN memories m ON m.id=me.memory_id WHERE me.entity_id=? AND (m.agent_id=? OR json_extract(m.metadata_json,'$.shared')=1) AND m.status='active' ORDER BY m.updated_at DESC LIMIT 100",
      )
      .all(id, agent);
    return { entity: entityView(row), memories };
  });
  app.post("/api/v1/entities/:id/aliases", async (req, reply) => {
    const agent = (req as any).agentId as string,
      { id } = req.params as { id: string };
    const parsed = z.object({ alias: z.string().trim().min(1).max(240) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "validation_error" });
    const entity = db
      .prepare("SELECT entity_type,normalized_name FROM entities WHERE id=? AND agent_id=?")
      .get(id, agent) as any;
    if (!entity) return reply.code(404).send({ error: "not_found" });
    const normalized = normalizeEntityName(parsed.data.alias);
    if (normalized === entity.normalized_name) return { ok: true, added: false };
    const collision = db
      .prepare("SELECT entity_id FROM entity_aliases WHERE agent_id=? AND entity_type=? AND normalized_alias=?")
      .get(agent, entity.entity_type, normalized) as any;
    if (collision && collision.entity_id !== id)
      return reply.code(409).send({ error: "alias_conflict", entityId: collision.entity_id });
    const result = db
      .prepare(
        "INSERT OR IGNORE INTO entity_aliases(id,agent_id,entity_type,entity_id,alias,normalized_alias,created_at) VALUES(?,?,?,?,?,?,?)",
      )
      .run(randomUUID(), agent, entity.entity_type, id, parsed.data.alias, normalized, new Date().toISOString());
    return { ok: true, added: result.changes > 0 };
  });
  app.post("/api/v1/memories/:id/entities", async (req, reply) => {
    const agent = (req as any).agentId as string,
      { id } = req.params as { id: string };
    const memory = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    if (!memory || (memory.agent_id !== agent && JSON.parse(memory.metadata_json || "{}").shared !== true))
      return reply.code(404).send({ error: "not_found" });
    const parsed = z
      .object({
        entityId: z.string().uuid(),
        mention: z.string().trim().min(1).max(240),
        role: z.string().max(80).default("mentioned"),
        confidence: z.number().min(0).max(1).default(0.8),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "validation_error" });
    if (!db.prepare("SELECT id FROM entities WHERE id=? AND agent_id=?").get(parsed.data.entityId, agent))
      return reply.code(404).send({ error: "entity_not_found" });
    linkMemoryEntity(id, parsed.data.entityId, parsed.data.mention, parsed.data.role, parsed.data.confidence);
    return reply.code(201).send({ ok: true });
  });
  app.get("/api/v1/memories/:id/entities", async (req, reply) => {
    const agent = (req as any).agentId as string,
      { id } = req.params as { id: string };
    const memory = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    if (!memory || (memory.agent_id !== agent && JSON.parse(memory.metadata_json || "{}").shared !== true))
      return reply.code(404).send({ error: "not_found" });
    const rows = db
      .prepare(
        "SELECT e.*,me.mention_text,me.role,me.confidence mention_confidence FROM memory_entities me JOIN entities e ON e.id=me.entity_id WHERE me.memory_id=? AND e.agent_id=? ORDER BY e.canonical_name",
      )
      .all(id, agent) as any[];
    return {
      entities: rows.map((row) => ({
        ...entityView(row),
        mention: row.mention_text,
        role: row.role,
        mentionConfidence: row.mention_confidence,
      })),
    };
  });
}
