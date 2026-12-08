import type { FastifyInstance, FastifyRequest } from "fastify";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { db } from "../db.js";
import {
  aiConfigured,
  chatConfigured,
  activeEmbedding,
  embedMemory,
  embedTexts,
  cosine,
  chatJson,
  providerDiagnostics,
} from "../ai.js";
import { registerEntityRoutes, resolveOrCreateEntity, linkMemoryEntity } from "../entities.js";
import {
  MEMORY_TEMPLATES,
  templateFor,
  normalizeFields,
  fieldsText,
  templatePromptText,
  type MemoryFields,
} from "../templates.js";
import { registerTopicRoutes } from "../topics.js";
type Req = FastifyRequest & { agentId?: string };
const parse = <T>(s: string, f: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return f;
  }
};
const present = (r: any) => ({
  id: r.id,
  type: r.type,
  title: r.title,
  content: r.content,
  tags: parse<string[]>(r.tags_json, []),
  source: r.source,
  agentId: r.agent_id,
  externalId: r.external_id,
  confidence: r.confidence,
  metadata: parse<Record<string, unknown>>(r.metadata_json, {}),
  fields: parse<MemoryFields>(r.fields_json ?? "{}", {}),
  status: r.status ?? "active",
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const schema = z.object({
  type: z.string().min(1).max(60).default("memory"),
  title: z.string().trim().min(1).max(300),
  content: z.string().trim().min(1).max(50000),
  tags: z.array(z.string().max(80)).max(40).default([]),
  source: z.string().max(160).optional(),
  external_id: z.string().max(200).optional(),
  confidence: z.number().min(0).max(1).optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
  fields: z.record(z.string(), z.unknown()).default({}),
  status: z.enum(["active", "archived", "suggested"]).default("active"),
});
/** Strictly validates template fields for API input; returns cleaned fields or a 400 payload. */
function checkFields(type: string, fields: unknown): { fields: MemoryFields } | { error: object } {
  const result = normalizeFields(type, fields, "strict");
  if (result.errors.length)
    return { error: { error: "invalid_fields", message: result.errors.join("; "), details: result.errors } };
  return { fields: result.fields };
}
/** Drops fields that do not fit the memory's (possibly changed) type. */
const fitFields = (type: string, fields: unknown) => normalizeFields(type, fields, "lenient").fields;
export function loadAgentKeys(raw = process.env.AGENT_API_KEYS): Map<string, Buffer> {
  if (!raw || !raw.trim()) return new Map();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("AGENT_API_KEYS must be a JSON object mapping agent IDs to secrets.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("AGENT_API_KEYS must be a JSON object mapping agent IDs to secrets.");
  const keys = new Map<string, Buffer>();
  for (const [id, key] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof key !== "string" || key.length < 32)
      throw new Error(`AGENT_API_KEYS entry "${id}" must be a string of at least 32 characters.`);
    if (key.startsWith("REPLACE_WITH")) {
      console.warn(
        `AGENT_API_KEYS entry "${id}" still uses the placeholder secret from .env.example; that agent is disabled until a real secret is set.`,
      );
      continue;
    }
    keys.set(id, Buffer.from(key));
  }
  return keys;
}
function authenticate(req: Req, keys: Map<string, Buffer>) {
  const token = req.headers.authorization?.startsWith("Bearer ")
    ? req.headers.authorization.slice(7)
    : (req.headers["x-api-key"] as string | undefined);
  if (!token) return null;
  const a = Buffer.from(token);
  for (const [id, b] of keys) {
    if (a.length === b.length && timingSafeEqual(a, b)) return id;
  }
  return null;
}
function save(agent: string, input: z.infer<typeof schema>, actorType: "user" | "agent" = "agent") {
  const now = new Date().toISOString(),
    id = randomUUID();
  const metadata = { ...input.metadata };
  if (actorType === "agent") metadata.shared = false;
  const old = input.external_id
    ? (db.prepare("SELECT * FROM memories WHERE agent_id=? AND external_id=?").get(agent, input.external_id) as any)
    : undefined;
  if (old) {
    if (!(db.prepare("SELECT COUNT(*) n FROM memory_versions WHERE memory_id=?").get(old.id) as any).n)
      recordVersion(
        old,
        old.agent_id,
        old.agent_id === "user" ? "user" : "agent",
        "baseline",
        "Initial snapshot captured before first amendment",
      );
    db.prepare(
      "UPDATE memories SET type=?,title=?,content=?,tags_json=?,fields_json=?,source=?,confidence=?,metadata_json=?,status=?,updated_at=? WHERE id=?",
    ).run(
      input.type,
      input.title,
      input.content,
      JSON.stringify(input.tags),
      JSON.stringify(fitFields(input.type, input.fields)),
      input.source ?? agent,
      input.confidence ?? null,
      JSON.stringify(metadata),
      input.status,
      now,
      old.id,
    );
    const updated = db.prepare("SELECT * FROM memories WHERE id=?").get(old.id) as any;
    recordVersion(
      updated,
      agent,
      actorType,
      "upsert",
      actorType === "user" ? "User updated existing memory" : "Agent updated existing memory",
      old,
    );
    return { id: old.id, created: false };
  }
  db.prepare(
    "INSERT INTO memories(id,type,title,content,tags_json,fields_json,source,agent_id,external_id,confidence,metadata_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    id,
    input.type,
    input.title,
    input.content,
    JSON.stringify(input.tags),
    JSON.stringify(fitFields(input.type, input.fields)),
    input.source ?? agent,
    agent,
    input.external_id ?? null,
    input.confidence ?? null,
    JSON.stringify(metadata),
    input.status,
    now,
    now,
  );
  const created = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
  recordVersion(
    created,
    agent,
    actorType,
    "created",
    actorType === "user" ? "User-created memory" : "Agent-created memory",
  );
  addSource(created, agent, "Original memory source");
  return { id, created: true };
}
function suggestRelationships(_agent: string, id: string, vector: number[]) {
  const rows = db
    .prepare(
      "SELECT m.id,e.vector_json FROM memories m JOIN embedding_cache e ON e.memory_id=m.id WHERE m.id<>? AND m.status='active' AND e.provider=? AND e.model=?",
    )
    .all(id, activeEmbedding().provider, activeEmbedding().model) as any[];
  const now = new Date().toISOString();
  rows
    .map((r) => ({ id: r.id as string, score: cosine(vector, JSON.parse(r.vector_json)) }))
    .filter((x) => x.score >= 0.75)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .forEach((x) => {
      const linked = db
        .prepare(
          "SELECT COUNT(*) n FROM relationships WHERE (source_id=? AND target_id=?) OR (source_id=? AND target_id=?)",
        )
        .get(id, x.id, x.id, id) as any;
      if (linked.n) return;
      db.prepare(
        "INSERT OR IGNORE INTO relationships(id,source_id,target_id,relationship,created_by,status,confidence,created_at) VALUES(?,?,?,?,?,'suggested',?,?)",
      ).run(randomUUID(), id, x.id, "related to", "auto-suggest", Math.round(x.score * 100) / 100, now);
    });
}
async function index(agent: string, id: string, title: string, content: string) {
  if (!aiConfigured()) return;
  const row = db.prepare("SELECT type,fields_json FROM memories WHERE id=?").get(id) as any;
  const structured = row ? fieldsText(row.type, parse<MemoryFields>(row.fields_json, {})) : "";
  let vector: number[] | undefined;
  try {
    vector = await embedMemory(id, title, structured ? content + "\n" + structured : content);
  } catch (e) {
    console.error("Embedding deferred:", e);
  }
  if (vector)
    try {
      suggestRelationships(agent, id, vector);
    } catch (e) {
      console.error("Relationship suggestion deferred:", e);
    }
}
async function hybridSearch(agent: string, query: string, limit: number) {
  const scope = "(m.agent_id=? OR json_extract(m.metadata_json,'$.shared')=1) AND m.status='active'";
  const lexical: any[] = [];
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  const match = [...new Set(terms)]
    .slice(0, 12)
    .map((t) => '"' + t.replace(/"/g, '""') + '"')
    .join(" OR ");
  if (match) {
    try {
      lexical.push(
        ...(db
          .prepare(
            "SELECT m.*,bm25(memories_fts,5.0,1.0,0.5,1.0) rank FROM memories_fts JOIN memories m ON m.rowid=memories_fts.rowid WHERE memories_fts MATCH ? AND " +
              scope +
              " ORDER BY rank LIMIT ?",
          )
          .all(match, agent, limit * 4) as any[]),
      );
    } catch (error) {
      console.warn("FTS search unavailable; using LIKE fallback:", error);
    }
  }
  if (!lexical.length && terms.length) {
    const rows = db
      .prepare("SELECT m.* FROM memories m WHERE " + scope + " ORDER BY m.updated_at DESC LIMIT 2000")
      .all(agent) as any[];
    lexical.push(
      ...rows
        .map((row) => ({
          ...row,
          rank: -terms.reduce(
            (n, t) =>
              n +
              ((String(row.title) + " " + String(row.content) + " " + String(row.tags_json)).toLowerCase().split(t)
                .length -
                1),
            0,
          ),
        }))
        .filter((r) => r.rank < 0)
        .sort((a, b) => a.rank - b.rank)
        .slice(0, limit * 4),
    );
  }
  let semantic: any[] = [];
  if (aiConfigured()) {
    try {
      const [vector] = await embedTexts([query]);
      semantic = (
        db
          .prepare(
            "SELECT m.*,e.vector_json FROM memories m JOIN embedding_cache e ON e.memory_id=m.id WHERE " +
              scope +
              " AND e.provider=? AND e.model=?",
          )
          .all(agent, activeEmbedding().provider, activeEmbedding().model) as any[]
      )
        .map((row) => ({ ...row, semanticScore: cosine(vector, JSON.parse(row.vector_json)) }))
        .filter((row) => row.semanticScore >= 0.35)
        .sort((a, b) => b.semanticScore - a.semanticScore)
        .slice(0, limit * 4);
    } catch (error) {
      console.error("Semantic search unavailable; retaining keyword results:", error);
    }
  }
  const fused = new Map<
    string,
    { row: any; score: number; keywordRank: number | null; semanticScore: number | null }
  >();
  lexical.forEach((row, i) => {
    const prior = fused.get(row.id) ?? { row, score: 0, keywordRank: null, semanticScore: null };
    prior.score += 1 / (60 + i + 1);
    prior.keywordRank = i + 1;
    fused.set(row.id, prior);
  });
  semantic.forEach((row, i) => {
    const prior = fused.get(row.id) ?? { row, score: 0, keywordRank: null, semanticScore: null };
    prior.score += 1 / (60 + i + 1);
    prior.semanticScore = row.semanticScore;
    fused.set(row.id, prior);
  });
  const queryTerms = [...new Set(terms)].slice(0, 20),
    normalizedQuery = query.toLowerCase().replace(/\s+/g, " ").trim();
  const reranked = [...fused.values()]
    .map((item) => {
      const title = String(item.row.title).toLowerCase(),
        body = (
          String(item.row.content) +
          " " +
          String(item.row.tags_json) +
          " " +
          fieldsText(item.row.type, parse<MemoryFields>(item.row.fields_json ?? "{}", {}))
        ).toLowerCase();
      const titleHits = queryTerms.filter((term) => title.includes(term)).length,
        bodyHits = queryTerms.filter((term) => body.includes(term)).length;
      const coverage = queryTerms.length ? (titleHits * 1.8 + bodyHits) / (queryTerms.length * 2.8) : 0;
      const phrase =
        normalizedQuery.length >= 4 && (title.includes(normalizedQuery) || body.includes(normalizedQuery)) ? 0.12 : 0;
      const titleBoost = queryTerms.length ? Math.min(0.12, (titleHits / queryTerms.length) * 0.12) : 0;
      const rerankScore = item.score + coverage * 0.035 + phrase + titleBoost;
      return { ...item, rerankScore, coverage };
    })
    .sort((a, b) => b.rerankScore - a.rerankScore);
  const results = reranked.slice(0, limit);
  return {
    mode: semantic.length ? (lexical.length ? "hybrid" : "semantic") : "keyword",
    results: results.map((x) => ({
      ...present(x.row),
      relevance: Number(x.rerankScore.toFixed(5)),
      fusionScore: Number(x.score.toFixed(5)),
      keywordRank: x.keywordRank,
      semanticScore: x.semanticScore === null ? null : Number(x.semanticScore.toFixed(4)),
      termCoverage: Number(x.coverage.toFixed(3)),
    })),
  };
}
const EXTRACT_PROMPT =
  "Extract durable facts, preferences, decisions, entities and project context from the text. Ignore transient chatter. Do not invent facts; preserve uncertainty.\nReturn JSON with memories:[{type,title,content,tags,confidence,fields}], relationships:[{from,to,label,confidence}], entities:[{name,type,description,aliases}], and mentions:[{memoryIndex,entityIndex,mention,role,confidence}]. Entity types should be person, organization, project, product, technology, place, event, concept, or other. Use canonical entity names consistently; put nicknames and alternate spellings in aliases. Each mention must reference a valid zero-based memoryIndex and entityIndex. Only extract entities explicitly supported by the source and only link a mention to the memory that supports it. Do not infer relationships between entities.\nWhen a memory is about a person, decision, recipe or project, set its type to that word and fill fields with the matching template keys below, using only details stated in the text; leave out unknown fields. Other memory types have no fields.\n" +
  templatePromptText();
type ExtractedMemory = {
  type: string;
  title: string;
  content: string;
  tags: string[];
  confidence: number;
  fields: MemoryFields;
};
type ExtractedRelationship = { from: number; to: number; label: string; confidence: number };
type ExtractedEntity = { name: string; type: string; description?: string; aliases: string[]; confidence: number };
type ExtractedMention = { memoryIndex: number; entityIndex: number; mention: string; role: string; confidence: number };
function normalizeExtraction(raw: any): {
  memories: ExtractedMemory[];
  relationships: ExtractedRelationship[];
  entities: ExtractedEntity[];
  mentions: ExtractedMention[];
} {
  const clamp = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.5;
  };
  const memories: ExtractedMemory[] = [];
  for (const m of Array.isArray(raw?.memories) ? raw.memories : []) {
    if (memories.length >= 200) break;
    const content = String(m?.content ?? "").trim();
    if (!content) continue;
    const title = (String(m?.title ?? "").trim() || content.split(/(?<=[.!?])\s/)[0]).slice(0, 300);
    const tags = Array.isArray(m?.tags)
      ? m.tags
          .map((t: unknown) => String(t).slice(0, 80))
          .filter(Boolean)
          .slice(0, 40)
      : [];
    const rawType = (String(m?.type ?? m?.category ?? "memory").trim() || "memory").slice(0, 60);
    const type = templateFor(rawType)?.type ?? rawType;
    memories.push({
      type,
      title,
      content,
      tags,
      confidence: clamp(m?.confidence),
      fields: fitFields(type, m?.fields),
    });
  }
  const resolve = (v: unknown): number => {
    if (typeof v === "number" && Number.isInteger(v)) return v;
    const s = String(v ?? "").trim();
    if (/^\d+$/.test(s)) return Number(s);
    const q = s.toLowerCase();
    if (!q) return -1;
    return memories.findIndex((m) => {
      const t = m.title.toLowerCase();
      return t === q || t.includes(q) || q.includes(t);
    });
  };
  const relationships: ExtractedRelationship[] = [];
  for (const r of Array.isArray(raw?.relationships) ? raw.relationships : []) {
    const from = resolve(r?.from ?? r?.source),
      to = resolve(r?.to ?? r?.target);
    if (from < 0 || to < 0 || from === to || from >= memories.length || to >= memories.length) continue;
    relationships.push({
      from,
      to,
      label: (String(r?.label ?? r?.relation ?? r?.relationship ?? "related to").trim() || "related to").slice(0, 100),
      confidence: clamp(r?.confidence),
    });
  }
  const entities: ExtractedEntity[] = [];
  for (const e of Array.isArray(raw?.entities) ? raw.entities : []) {
    if (entities.length >= 300) break;
    const name = String(e?.name ?? e?.canonical_name ?? "").trim(),
      type = String(e?.type ?? e?.entity_type ?? "concept")
        .trim()
        .toLowerCase();
    if (!name || !type) continue;
    const aliases: string[] = Array.isArray(e?.aliases)
      ? Array.from(
          new Set<string>(e.aliases.map((a: unknown) => String(a).trim()).filter((a: string) => Boolean(a))),
        ).slice(0, 20)
      : [];
    entities.push({
      name: name.slice(0, 240),
      type: type.slice(0, 60),
      description: e?.description ? String(e.description).slice(0, 2000) : undefined,
      aliases,
      confidence: clamp(e?.confidence),
    });
  }
  const mentions: ExtractedMention[] = [];
  for (const m of Array.isArray(raw?.mentions) ? raw.mentions : []) {
    const memoryIndex = Number(m?.memoryIndex ?? m?.memory_index),
      entityIndex = Number(m?.entityIndex ?? m?.entity_index);
    if (
      !Number.isInteger(memoryIndex) ||
      !Number.isInteger(entityIndex) ||
      memoryIndex < 0 ||
      memoryIndex >= memories.length ||
      entityIndex < 0 ||
      entityIndex >= entities.length
    )
      continue;
    const mention = String(m?.mention ?? entities[entityIndex].name).trim();
    if (!mention) continue;
    mentions.push({
      memoryIndex,
      entityIndex,
      mention: mention.slice(0, 240),
      role: String(m?.role ?? "mentioned").slice(0, 80),
      confidence: clamp(m?.confidence),
    });
  }
  return { memories, relationships, entities, mentions };
}
async function groundedAnswer(
  agent: string | null,
  query: string,
  limit: number,
): Promise<{ answer: string; caveats?: string[]; sources: { id: string; title: string }[] }> {
  let rows: any[] = [];
  const scope = agent ? " AND (m.agent_id=? OR json_extract(m.metadata_json,'$.shared')=1)" : "",
    scopeParams: any[] = agent ? [agent] : [];
  if (aiConfigured()) {
    try {
      const [q] = await embedTexts([query]);
      rows = (
        db
          .prepare(
            "SELECT m.*,e.vector_json FROM memories m JOIN embedding_cache e ON e.memory_id=m.id WHERE m.status='active' AND e.provider=? AND e.model=?" +
              scope,
          )
          .all(activeEmbedding().provider, activeEmbedding().model, ...scopeParams) as any[]
      )
        .map((r) => ({ r, s: cosine(q, JSON.parse(r.vector_json)) }))
        .filter((x) => x.s > 0.6)
        .sort((a, b) => b.s - a.s)
        .slice(0, limit)
        .map((x) => x.r);
    } catch (e) {
      console.error("Answer recall fallback:", e);
    }
  }
  if (!rows.length) {
    const terms = query
      .toLowerCase()
      .split(/\W+/)
      .filter((x) => x.length > 2);
    const lscope = agent ? "(agent_id=? OR json_extract(metadata_json,'$.shared')=1) AND " : "";
    rows = (
      db
        .prepare("SELECT * FROM memories WHERE " + lscope + "status='active' ORDER BY updated_at DESC LIMIT 2000")
        .all(...scopeParams) as any[]
    )
      .map((r) => ({
        r,
        s: terms.reduce(
          (n: number, t: string) => n + (`${r.title} ${r.content} ${r.tags_json}`.toLowerCase().split(t).length - 1),
          0,
        ),
      }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, limit)
      .map((x) => x.r);
  }
  if (!rows.length) return { answer: "I don't have relevant memories to answer that yet.", sources: [] };
  const result = await chatJson<{ answer: string; caveats?: unknown }>(
    "Answer only from the supplied memory context. Distinguish known facts from uncertainty. Never invent missing personal details. Return JSON with answer (a string) and caveats (an array of strings).",
    JSON.stringify({ question: query, memories: rows.map(present) }),
  );
  const caveats = Array.isArray(result.caveats)
    ? result.caveats.map((c) => String(c))
    : typeof result.caveats === "string" && result.caveats.trim()
      ? [result.caveats]
      : [];
  return { answer: result.answer, caveats, sources: rows.map((r) => ({ id: r.id, title: r.title })) };
}

const isShared = (row: any) => parse<Record<string, unknown>>(row.metadata_json, {}).shared === true;
function preserveAgentMetadata(old: any, proposal: any) {
  if (proposal.metadata) {
    const current = present(old).metadata;
    proposal.metadata = { ...current, ...proposal.metadata, shared: current.shared === true };
  }
  return proposal;
}
function snapshot(row: any) {
  return present(row);
}
function recordVersion(
  row: any,
  actor: string,
  actorType: string,
  changeType = "edit",
  note: string | null = null,
  previous?: any,
) {
  const version = (
    db.prepare("SELECT COALESCE(MAX(version),0)+1 n FROM memory_versions WHERE memory_id=?").get(row.id) as any
  ).n;
  const current: any = snapshot(row),
    before: any = previous ? snapshot(previous) : null,
    changes: Record<string, { from: unknown; to: unknown }> = {};
  if (before)
    for (const key of ["type", "title", "content", "tags", "fields", "source", "confidence", "metadata", "status"]) {
      if (JSON.stringify(before[key]) !== JSON.stringify(current[key]))
        changes[key] = { from: before[key], to: current[key] };
    }
  db.prepare(
    "INSERT INTO memory_versions(id,memory_id,version,snapshot_json,changes_json,changed_by,actor_type,change_type,change_note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
  ).run(
    randomUUID(),
    row.id,
    version,
    JSON.stringify(current),
    JSON.stringify(changes),
    actor,
    actorType,
    changeType,
    note,
    new Date().toISOString(),
  );
}
function addSource(row: any, addedBy: string, label?: string) {
  db.prepare(
    "INSERT INTO memory_sources(id,memory_id,source_memory_id,source_agent,source_label,source_snapshot_json,added_by,created_at) VALUES(?,?,?,?,?,?,?,?)",
  ).run(
    randomUUID(),
    row.id,
    row.id,
    row.agent_id,
    label ?? row.source,
    JSON.stringify(snapshot(row)),
    addedBy,
    new Date().toISOString(),
  );
}
function proposeAmendment(
  memoryId: string,
  actor: string,
  actorType: string,
  proposal: any,
  baseUpdatedAt: string,
  note?: string,
) {
  const prior = db
    .prepare(
      "SELECT id FROM memory_amendments WHERE memory_id=? AND proposed_by=? AND actor_type=? AND status='pending' AND proposal_json=?",
    )
    .get(memoryId, actor, actorType, JSON.stringify(proposal)) as any;
  if (prior) return { id: prior.id, conflict: false, duplicate: true };
  const id = randomUUID(),
    now = new Date().toISOString();
  const pending = db
    .prepare("SELECT id,proposal_json FROM memory_amendments WHERE memory_id=? AND status='pending'")
    .all(memoryId) as any[];
  const conflicts: string[] = [];
  for (const item of pending) {
    const prior = JSON.parse(item.proposal_json);
    const overlap = Object.keys(proposal).some(
      (k) => Object.prototype.hasOwnProperty.call(prior, k) && JSON.stringify(prior[k]) !== JSON.stringify(proposal[k]),
    );
    if (overlap) conflicts.push(item.id);
  }
  db.prepare(
    "INSERT INTO memory_amendments(id,memory_id,proposed_by,actor_type,proposal_json,base_updated_at,status,change_note,created_at) VALUES(?,?,?,?,?,?,'pending',?,?)",
  ).run(id, memoryId, actor, actorType, JSON.stringify(proposal), baseUpdatedAt, note ?? null, now);
  if (conflicts.length) {
    const ids = [...conflicts, id];
    db.prepare(
      "INSERT INTO memory_conflicts(id,memory_id,amendment_ids_json,status,created_at) VALUES(?,?,?,'open',?)",
    ).run(randomUUID(), memoryId, JSON.stringify(ids), now);
  }
  return { id, conflict: conflicts.length > 0, duplicate: false };
}

export async function registerWorkspaceRoutes(app: FastifyInstance) {
  const agentKeys = loadAgentKeys();
  app.get("/api/health", async () => ({ ok: true, service: "Neural Nexus" }));
  app.addHook("preHandler", async (req, reply) => {
    const path = req.url.split("?")[0];
    if (path === "/api/health") return;
    if (req.url.startsWith("/api/") && !req.url.startsWith("/api/v1/")) {
      if (process.env.ENABLE_LOCAL_WORKSPACE_ROUTES !== "true") return reply.code(404).send({ error: "not_found" });
      return;
    }
    if (!req.url.startsWith("/api/v1/")) return;
    const id = authenticate(req as Req, agentKeys);
    if (!id) return reply.code(401).send({ error: "unauthorized" });
    (req as Req).agentId = id;
  });
  // Local desktop workspace endpoints are bound to localhost by default.
  app.get("/api/memories", async (req) => {
    const q = ((req.query as { q?: string }).q ?? "").trim().slice(0, 300),
      p = `%${q}%`;
    const select =
      "SELECT m.*,mt.topic_id,mt.pinned topic_pinned FROM memories m LEFT JOIN memory_topics mt ON mt.memory_id=m.id";
    const rows = q
      ? db
          .prepare(
            select +
              " WHERE m.title LIKE ? OR m.content LIKE ? OR m.tags_json LIKE ? OR m.fields_json LIKE ? ORDER BY m.updated_at DESC LIMIT 250",
          )
          .all(p, p, p, p)
      : db.prepare(select + " ORDER BY m.updated_at DESC LIMIT 250").all();
    return {
      memories: (rows as any[]).map((r) => ({
        ...present(r),
        topicId: r.topic_id ?? null,
        topicPinned: r.topic_pinned === 1,
      })),
    };
  });
  app.post("/api/memories", async (req, reply) => {
    const v = schema.safeParse(req.body);
    if (!v.success) return reply.code(400).send({ error: "validation_error", details: v.error.flatten() });
    const checked = checkFields(v.data.type, v.data.fields);
    if ("error" in checked) return reply.code(400).send(checked.error);
    const out = save("user", { ...v.data, fields: checked.fields }, "user");
    await index("user", out.id, v.data.title, v.data.content);
    return reply.code(out.created ? 201 : 200).send({ ok: true, memoryId: out.id, created: out.created });
  });
  app.patch("/api/memories/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const old = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    if (!old) return reply.code(404).send({ error: "not_found" });
    const patch = schema.partial().omit({ source: true, external_id: true }).safeParse(req.body);
    if (!patch.success) return reply.code(400).send({ error: "validation_error", details: patch.error.flatten() });
    const v = schema.parse({
      ...present(old),
      external_id: old.external_id ?? undefined,
      confidence: old.confidence ?? undefined,
      ...patch.data,
    });
    let fields: MemoryFields;
    if (patch.data.fields !== undefined) {
      const checked = checkFields(v.type, patch.data.fields);
      if ("error" in checked) return reply.code(400).send(checked.error);
      fields = checked.fields;
    } else fields = fitFields(v.type, v.fields);
    if (!(db.prepare("SELECT COUNT(*) n FROM memory_versions WHERE memory_id=?").get(id) as any).n)
      recordVersion(
        old,
        old.agent_id,
        old.agent_id === "user" ? "user" : "agent",
        "baseline",
        "Initial snapshot captured before first edit",
      );
    const now = new Date().toISOString();
    db.prepare(
      "UPDATE memories SET type=?,title=?,content=?,tags_json=?,fields_json=?,confidence=?,metadata_json=?,status=?,updated_at=? WHERE id=?",
    ).run(
      v.type,
      v.title,
      v.content,
      JSON.stringify(v.tags),
      JSON.stringify(fields),
      v.confidence ?? null,
      JSON.stringify(v.metadata),
      v.status,
      now,
      id,
    );
    const updated = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    recordVersion(updated, "user", "user", "edit", "User edited memory", old);
    db.prepare("DELETE FROM embedding_cache WHERE memory_id=?").run(id);
    await index(old.agent_id, id, v.title, v.content);
    return { ok: true, updatedAt: now };
  });
  app.delete("/api/memories/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const old = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    if (!old) return reply.code(404).send({ error: "not_found" });
    if (old.status !== "archived") {
      if (!(db.prepare("SELECT COUNT(*) n FROM memory_versions WHERE memory_id=?").get(id) as any).n)
        recordVersion(
          old,
          old.agent_id,
          old.agent_id === "user" ? "user" : "agent",
          "baseline",
          "Initial snapshot captured before archive",
        );
      const now = new Date().toISOString();
      const metadata = { ...present(old).metadata, archivedAt: now };
      db.prepare("UPDATE memories SET status='archived',metadata_json=?,updated_at=? WHERE id=?").run(
        JSON.stringify(metadata),
        now,
        id,
      );
      const archived = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
      recordVersion(archived, "user", "user", "archived", "User archived memory", old);
    }
    return { ok: true, archived: true };
  });

  app.post("/api/memories/:id/restore", async (req, reply) => {
    const { id } = req.params as { id: string };
    const old = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    if (!old) return reply.code(404).send({ error: "not_found" });
    if (old.status !== "archived") return { ok: true, restored: false };
    const metadata = { ...present(old).metadata };
    delete metadata.archivedAt;
    const now = new Date().toISOString();
    db.prepare("UPDATE memories SET status='active',metadata_json=?,updated_at=? WHERE id=?").run(
      JSON.stringify(metadata),
      now,
      id,
    );
    const restored = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    recordVersion(restored, "user", "user", "restored", "User restored archived memory", old);
    return { ok: true, restored: true };
  });
  app.get("/api/memories/:id/versions", async (req, reply) => {
    const { id } = req.params as { id: string };
    const memory = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    if (!memory) return reply.code(404).send({ error: "not_found" });
    const count = (db.prepare("SELECT COUNT(*) n FROM memory_versions WHERE memory_id=?").get(id) as any).n;
    if (!count)
      recordVersion(
        memory,
        memory.agent_id,
        memory.agent_id === "user" ? "user" : "agent",
        "baseline",
        "Initial snapshot captured when version history was enabled",
      );
    return {
      versions: db
        .prepare(
          "SELECT id,version,changed_by changedBy,actor_type actorType,change_type changeType,change_note changeNote,changes_json changesJson,created_at createdAt FROM memory_versions WHERE memory_id=? ORDER BY version DESC",
        )
        .all(id)
        .map((v: any) => ({ ...v, changes: JSON.parse(v.changesJson ?? "{}") })),
    };
  });
  app.post("/api/memories/:id/revert/:versionId", async (req, reply) => {
    const { id, versionId } = req.params as { id: string; versionId: string };
    const current = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    const version = db.prepare("SELECT * FROM memory_versions WHERE id=? AND memory_id=?").get(versionId, id) as any;
    if (!current || !version) return reply.code(404).send({ error: "not_found" });
    const v = JSON.parse(version.snapshot_json);
    const now = new Date().toISOString();
    db.prepare(
      "UPDATE memories SET type=?,title=?,content=?,tags_json=?,fields_json=?,source=?,confidence=?,metadata_json=?,status=?,updated_at=? WHERE id=?",
    ).run(
      v.type,
      v.title,
      v.content,
      JSON.stringify(v.tags ?? []),
      JSON.stringify(fitFields(v.type, v.fields ?? {})),
      v.source,
      v.confidence ?? null,
      JSON.stringify(v.metadata ?? {}),
      v.status,
      now,
      id,
    );
    const restored = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    recordVersion(restored, "user", "user", "revert", `Restored version ${version.version}`, current);
    db.prepare("DELETE FROM embedding_cache WHERE memory_id=?").run(id);
    await index(current.agent_id, id, v.title, v.content);
    return { ok: true, revertedTo: version.version };
  });
  app.get("/api/amendments", async () => ({
    amendments: db
      .prepare(
        "SELECT a.*,m.title memoryTitle,m.content currentContent FROM memory_amendments a JOIN memories m ON m.id=a.memory_id WHERE a.status='pending' ORDER BY a.created_at DESC",
      )
      .all()
      .map((a: any) => ({ ...a, proposal: JSON.parse(a.proposal_json) })),
  }));
  app.post("/api/amendments/:id/review", async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = z
      .object({ status: z.enum(["approved", "rejected"]), note: z.string().max(500).optional() })
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "validation_error" });
    const a = db.prepare("SELECT * FROM memory_amendments WHERE id=? AND status='pending'").get(id) as any;
    if (!a) return reply.code(404).send({ error: "pending_amendment_not_found" });
    const current = db.prepare("SELECT * FROM memories WHERE id=?").get(a.memory_id) as any;
    if (!current) return reply.code(404).send({ error: "not_found" });
    const now = new Date().toISOString();
    if (b.data.status === "approved") {
      if (current.updated_at !== a.base_updated_at) {
        db.prepare(
          "INSERT INTO memory_conflicts(id,memory_id,amendment_ids_json,status,created_at) VALUES(?,?,?,'open',?)",
        ).run(randomUUID(), a.memory_id, JSON.stringify([id]), now);
        return reply.code(409).send({
          error: "stale_amendment_conflict",
          message: "Memory changed after this amendment was proposed. Review the latest version before approving.",
        });
      }
      const proposal = JSON.parse(a.proposal_json);
      const v = schema.parse({
        ...present(current),
        external_id: current.external_id ?? undefined,
        confidence: current.confidence ?? undefined,
        ...proposal,
      });
      if (!(db.prepare("SELECT COUNT(*) n FROM memory_versions WHERE memory_id=?").get(a.memory_id) as any).n)
        recordVersion(
          current,
          current.agent_id,
          current.agent_id === "user" ? "user" : "agent",
          "baseline",
          "Initial snapshot captured before first amendment",
        );
      db.prepare(
        "UPDATE memories SET type=?,title=?,content=?,tags_json=?,fields_json=?,confidence=?,metadata_json=?,status=?,updated_at=? WHERE id=?",
      ).run(
        v.type,
        v.title,
        v.content,
        JSON.stringify(v.tags),
        JSON.stringify(fitFields(v.type, v.fields)),
        v.confidence ?? null,
        JSON.stringify(v.metadata),
        v.status,
        now,
        a.memory_id,
      );
      const updated = db.prepare("SELECT * FROM memories WHERE id=?").get(a.memory_id) as any;
      recordVersion(
        updated,
        "user",
        "user",
        "approved_amendment",
        `Approved amendment proposed by ${a.proposed_by} (${a.actor_type})`,
        current,
      );
      db.prepare("DELETE FROM embedding_cache WHERE memory_id=?").run(a.memory_id);
      await index(current.agent_id, a.memory_id, v.title, v.content);
    }
    db.prepare("UPDATE memory_amendments SET status=?,reviewed_at=?,reviewed_by='user' WHERE id=?").run(
      b.data.status,
      now,
      id,
    );
    const openConflicts = db
      .prepare("SELECT id,amendment_ids_json FROM memory_conflicts WHERE memory_id=? AND status='open'")
      .all(a.memory_id) as any[];
    for (const conflict of openConflicts) {
      const ids = JSON.parse(conflict.amendment_ids_json) as string[];
      const stillPending = ids.some(
        (amendmentId) =>
          (db.prepare("SELECT status FROM memory_amendments WHERE id=?").get(amendmentId) as any)?.status === "pending",
      );
      if (!stillPending)
        db.prepare("UPDATE memory_conflicts SET status='resolved',resolved_at=?,resolution_note=? WHERE id=?").run(
          now,
          b.data.note ?? b.data.status,
          conflict.id,
        );
    }
    return { ok: true, status: b.data.status };
  });
  app.get("/api/memories/:id/conflicts", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!db.prepare("SELECT 1 FROM memories WHERE id=?").get(id)) return reply.code(404).send({ error: "not_found" });
    return {
      conflicts: db
        .prepare(
          "SELECT id,amendment_ids_json amendmentIds,status,created_at createdAt,resolved_at resolvedAt,resolution_note resolutionNote FROM memory_conflicts WHERE memory_id=? AND status='open' ORDER BY created_at DESC",
        )
        .all(id)
        .map((x: any) => ({ ...x, amendmentIds: JSON.parse(x.amendmentIds) })),
    };
  });
  app.get("/api/memories/:id/sources", async (req, reply) => {
    const { id } = req.params as { id: string };
    const memory = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    if (!memory) return reply.code(404).send({ error: "not_found" });
    const count = (db.prepare("SELECT COUNT(*) n FROM memory_sources WHERE memory_id=?").get(id) as any).n;
    if (!count) addSource(memory, memory.agent_id, "Original source (baseline)");
    return {
      sources: db
        .prepare(
          "SELECT id,source_memory_id sourceMemoryId,source_agent sourceAgent,source_label sourceLabel,source_snapshot_json snapshot,added_by addedBy,created_at createdAt FROM memory_sources WHERE memory_id=? ORDER BY created_at",
        )
        .all(id)
        .map((s: any) => ({ ...s, snapshot: JSON.parse(s.snapshot) })),
    };
  });
  app.post("/api/memories/merge", async (req, reply) => {
    const b = z
      .object({ primaryId: z.string().uuid(), duplicateId: z.string().uuid() })
      .refine((x) => x.primaryId !== x.duplicateId)
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "validation_error" });
    const primary = db.prepare("SELECT * FROM memories WHERE id=?").get(b.data.primaryId) as any,
      duplicate = db.prepare("SELECT * FROM memories WHERE id=?").get(b.data.duplicateId) as any;
    if (!primary || !duplicate) return reply.code(404).send({ error: "memory_not_found" });
    if (!(db.prepare("SELECT COUNT(*) n FROM memory_versions WHERE memory_id=?").get(primary.id) as any).n)
      recordVersion(
        primary,
        primary.agent_id,
        primary.agent_id === "user" ? "user" : "agent",
        "baseline",
        "Initial snapshot captured before merge",
      );
    addSource(primary, "user", "Primary memory source");
    addSource(duplicate, "user", "Merged duplicate source");
    const inheritedSources = db.prepare("SELECT * FROM memory_sources WHERE memory_id=?").all(duplicate.id) as any[];
    for (const source of inheritedSources)
      db.prepare(
        "INSERT INTO memory_sources(id,memory_id,source_memory_id,source_agent,source_label,source_snapshot_json,added_by,created_at) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        randomUUID(),
        primary.id,
        source.source_memory_id,
        source.source_agent,
        source.source_label,
        source.source_snapshot_json,
        source.added_by,
        source.created_at,
      );
    const p = present(primary),
      d = present(duplicate);
    const tags = [...new Set([...p.tags, ...d.tags])];
    const content = p.content.includes(d.content)
      ? p.content
      : d.content.includes(p.content)
        ? d.content
        : `${p.content}\n\nAdditional context from merged memory:\n${d.content}`;
    // Primary field values win; the duplicate fills gaps when it fits the primary's template.
    const fields = { ...fitFields(p.type, d.fields), ...fitFields(p.type, p.fields) };
    const now = new Date().toISOString();
    db.prepare("UPDATE memories SET content=?,tags_json=?,fields_json=?,metadata_json=?,updated_at=? WHERE id=?").run(
      content,
      JSON.stringify(tags),
      JSON.stringify(fields),
      JSON.stringify({
        ...p.metadata,
        mergedSources: [...(Array.isArray(p.metadata.mergedSources) ? p.metadata.mergedSources : []), duplicate.id],
      }),
      now,
      primary.id,
    );
    db.prepare("UPDATE memories SET status='archived',metadata_json=?,updated_at=? WHERE id=?").run(
      JSON.stringify({ ...d.metadata, mergedInto: primary.id }),
      now,
      duplicate.id,
    );
    const linked = db
      .prepare("SELECT * FROM relationships WHERE source_id=? OR target_id=?")
      .all(duplicate.id, duplicate.id) as any[];
    for (const edge of linked) {
      const source = edge.source_id === duplicate.id ? primary.id : edge.source_id,
        target = edge.target_id === duplicate.id ? primary.id : edge.target_id;
      if (source !== target)
        db.prepare(
          "INSERT OR IGNORE INTO relationships(id,source_id,target_id,relationship,created_by,status,confidence,created_at) VALUES(?,?,?,?,?,?,?,?)",
        ).run(
          randomUUID(),
          source,
          target,
          edge.relationship,
          edge.created_by,
          edge.status,
          edge.confidence,
          edge.created_at,
        );
    }
    db.prepare("DELETE FROM relationships WHERE source_id=? OR target_id=?").run(duplicate.id, duplicate.id);
    const merged = db.prepare("SELECT * FROM memories WHERE id=?").get(primary.id) as any;
    recordVersion(merged, "user", "user", "merge", "Merged duplicate memory and preserved its provenance", primary);
    db.prepare("DELETE FROM embedding_cache WHERE memory_id IN (?,?)").run(primary.id, duplicate.id);
    await index(primary.agent_id, primary.id, merged.title, content);
    return { ok: true, primaryId: primary.id, archivedDuplicateId: duplicate.id };
  });

  app.get("/api/graph", async (req) => {
    const limit = Math.min(Number((req.query as { limit?: string }).limit ?? 300), 500);
    const nodes = db
      .prepare(
        "SELECT m.*,mt.topic_id FROM memories m LEFT JOIN memory_topics mt ON mt.memory_id=m.id WHERE m.status!='archived' ORDER BY m.updated_at DESC LIMIT ?",
      )
      .all(limit) as any[];
    const ids = nodes.map((n) => n.id);
    const edges = ids.length
      ? db
          .prepare(
            `SELECT * FROM relationships WHERE source_id IN (${ids.map(() => "?").join(",")}) AND target_id IN (${ids.map(() => "?").join(",")})`,
          )
          .all(...ids, ...ids)
      : [];
    return {
      nodes: nodes.map((n) => ({
        id: n.id,
        type: n.type,
        title: n.title,
        source: n.source,
        status: n.status ?? "active",
        topicId: n.topic_id ?? null,
      })),
      edges: (edges as any[]).map((e) => ({
        id: e.id,
        source: e.source_id,
        target: e.target_id,
        label: e.relationship,
        status: e.status,
        confidence: e.confidence,
      })),
    };
  });
  app.get("/api/duplicates", async (req, reply) => {
    const q = z
      .object({
        limit: z.coerce.number().int().min(1).max(100).default(40),
        threshold: z.coerce.number().min(0.5).max(0.98).default(0.78),
      })
      .safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: "validation_error" });
    const rows = db
      .prepare("SELECT * FROM memories WHERE status='active' ORDER BY updated_at DESC LIMIT 3000")
      .all() as any[];
    const normalize = (value: string) =>
      value
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .replace(/\s+/g, " ");
    const tokens = (value: string) =>
      new Set(
        normalize(value)
          .split(" ")
          .filter((x) => x.length > 1),
      );
    const similarity = (a: Set<string>, b: Set<string>) => {
      if (!a.size && !b.size) return 1;
      let common = 0;
      for (const token of a) if (b.has(token)) common++;
      return common / (a.size + b.size - common);
    };
    const prepared = rows.map((row) => ({
      ...row,
      nTitle: normalize(row.title),
      nContent: normalize(row.content),
      tokens: tokens(row.title + " " + row.content + " " + parse<string[]>(row.tags_json, []).join(" ")),
    }));
    const pairs: any[] = [];
    for (let i = 0; i < prepared.length; i++)
      for (let j = i + 1; j < prepared.length; j++) {
        const a = prepared[i],
          b = prepared[j];
        if (a.agent_id !== b.agent_id && !isShared(a) && !isShared(b)) continue;
        const exact = a.nContent === b.nContent || (a.nTitle === b.nTitle && a.nContent === b.nContent);
        const titleScore = similarity(tokens(a.title), tokens(b.title)),
          bodyScore = similarity(tokens(a.content), tokens(b.content));
        const score = exact ? 1 : Math.max(similarity(a.tokens, b.tokens), titleScore * 0.35 + bodyScore * 0.65);
        if (!exact && score < q.data.threshold) continue;
        pairs.push({
          kind: exact ? "exact" : "near",
          score: Number(score.toFixed(4)),
          left: present(a),
          right: present(b),
        });
      }
    pairs.sort((a, b) => Number(b.kind === "exact") - Number(a.kind === "exact") || b.score - a.score);
    return { total: pairs.length, threshold: q.data.threshold, pairs: pairs.slice(0, q.data.limit) };
  });
  app.get("/api/diagnostics", async () => {
    const totals = db
      .prepare(
        "SELECT COUNT(*) total,SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) active,SUM(CASE WHEN status='archived' THEN 1 ELSE 0 END) archived FROM memories",
      )
      .get() as any;
    const embedded = (
      db
        .prepare("SELECT COUNT(*) n FROM embedding_cache e JOIN memories m ON m.id=e.memory_id WHERE m.status='active'")
        .get() as any
    ).n;
    const jobs = db
      .prepare(
        "SELECT id,source_ref source,status,created_at createdAt,updated_at updatedAt,result_json result FROM extraction_jobs ORDER BY created_at DESC LIMIT 20",
      )
      .all() as any[];
    const counts = db.prepare("SELECT status,COUNT(*) count FROM extraction_jobs GROUP BY status").all() as any[];
    const relationships = db.prepare("SELECT status,COUNT(*) count FROM relationships GROUP BY status").all() as any[];
    return {
      generatedAt: new Date().toISOString(),
      memories: {
        total: totals.total ?? 0,
        active: totals.active ?? 0,
        archived: totals.archived ?? 0,
        embedded,
        embeddingCoverage: totals.active ? Number((embedded / totals.active).toFixed(3)) : 0,
      },
      extractions: {
        byStatus: counts,
        recent: jobs.map((job) => {
          const result = parse<any>(job.result, {});
          return {
            id: job.id,
            source: job.source,
            status: job.status,
            createdAt: job.createdAt,
            updatedAt: job.updatedAt,
            error: job.status === "failed" ? (result.error ?? "Extraction failed") : null,
          };
        }),
      },
      relationships: relationships,
      providers: providerDiagnostics(),
    };
  });
  app.get("/api/stats", async () => ({
    memories: (db.prepare("SELECT COUNT(*) n FROM memories WHERE status!='archived'").get() as any).n,
    relationships: (db.prepare("SELECT COUNT(*) n FROM relationships").get() as any).n,
    embedded: (db.prepare("SELECT COUNT(*) n FROM embedding_cache").get() as any).n,
    agents: db
      .prepare(
        "SELECT agent_id id,COUNT(*) memoryCount,MAX(updated_at) lastActive FROM memories GROUP BY agent_id ORDER BY lastActive DESC",
      )
      .all(),
    aiConfigured: aiConfigured(),
  }));
  app.post("/api/extract", async (req, reply) => {
    const b = z
      .object({ text: z.string().trim().min(20).max(20000), source: z.string().max(160).default("manual capture") })
      .safeParse(req.body);
    if (!b.success)
      return reply
        .code(400)
        .send({ error: "validation_error", message: "Paste at least 20 characters of source text (maximum 20,000)." });
    if (!chatConfigured())
      return reply.code(503).send({
        error: "ai_not_configured",
        message:
          "AI extraction is not configured. Add an OpenRouter or Gemini chat API key and chat model in the server environment.",
      });
    try {
      const extracted = normalizeExtraction(await chatJson<any>(EXTRACT_PROMPT, b.data.text));
      if (!extracted.memories.length)
        return reply.code(422).send({
          error: "no_candidates",
          message:
            "The AI response did not contain any usable memory candidates. Try adding more context or clearer factual statements.",
        });
      const job = randomUUID(),
        now = new Date().toISOString();
      db.prepare(
        "INSERT INTO extraction_jobs(id,source_agent,source_ref,input_text,status,result_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
      ).run(job, b.data.source, null, b.data.text, "review", JSON.stringify(extracted), now, now);
      return { jobId: job, ...extracted };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown extraction error";
      const now = new Date().toISOString();
      db.prepare(
        "INSERT INTO extraction_jobs(id,source_agent,source_ref,input_text,status,result_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        randomUUID(),
        "manual",
        b.data.source,
        b.data.text,
        "failed",
        JSON.stringify({ error: message.slice(0, 500) }),
        now,
        now,
      );
      req.log.error({ err: error }, "Memory extraction failed");
      return reply
        .code(502)
        .send({ error: "extraction_provider_failed", message: "The AI extraction request failed. " + message });
    }
  });
  app.post("/api/extract/:jobId/approve", async (req, reply) => {
    const { jobId } = req.params as { jobId: string };
    const job = db.prepare("SELECT * FROM extraction_jobs WHERE id=?").get(jobId) as any;
    if (!job) return reply.code(404).send({ error: "not_found" });
    if (job.status === "approved") return { ok: true, alreadyApproved: true, created: 0 };
    if (job.status !== "review") return reply.code(409).send({ error: "invalid_state", status: job.status });
    const result = JSON.parse(job.result_json ?? "{}") as {
      memories: any[];
      relationships: any[];
      entities?: any[];
      mentions?: any[];
    };
    const candidateSchema = z.object({
      sourceIndex: z.number().int().min(0).max(199),
      type: z.string().min(1).max(60),
      title: z.string().trim().min(1).max(300),
      content: z.string().trim().min(1).max(50000),
      tags: z.array(z.string().max(80)).max(40),
      confidence: z.number().min(0).max(1),
      fields: z.record(z.string(), z.unknown()).optional(),
    });
    const body = z
      .object({ candidates: z.array(candidateSchema).max(200) })
      .optional()
      .safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "validation_error", details: body.error.flatten() });
    const candidates =
      body.data?.candidates ?? (result.memories ?? []).map((m: any, sourceIndex: number) => ({ ...m, sourceIndex }));
    if (!candidates.length)
      return reply.code(400).send({
        error: "no_candidates_selected",
        message: "Select at least one candidate to approve, or reject the extraction.",
      });
    if (new Set(candidates.map((c) => c.sourceIndex)).size !== candidates.length)
      return reply.code(400).send({ error: "duplicate_candidate_index" });
    if (candidates.some((c) => c.sourceIndex >= (result.memories ?? []).length))
      return reply.code(400).send({ error: "invalid_candidate_index" });
    for (const candidate of candidates) {
      const checked = checkFields(candidate.type, candidate.fields ?? {});
      if ("error" in checked) return reply.code(400).send(checked.error);
      candidate.fields = checked.fields;
    }
    const saved = db.transaction(() => {
      const ids = new Map<number, string>();
      for (const candidate of candidates) {
        const v = schema.safeParse({
          ...candidate,
          source: job.source_agent,
          status: "active",
          metadata: { extractionJob: jobId },
        });
        if (!v.success) throw new Error("A candidate failed memory validation: " + v.error.message);
        ids.set(candidate.sourceIndex, save(job.source_agent, v.data, "user").id);
      }
      let relationships = 0;
      for (const edge of result.relationships ?? []) {
        const a = ids.get(edge.from),
          b = ids.get(edge.to);
        if (a && b && a !== b) {
          const inserted = db
            .prepare(
              "INSERT OR IGNORE INTO relationships(id,source_id,target_id,relationship,created_by,status,confidence,created_at) VALUES(?,?,?,?,?,'suggested',?,?)",
            )
            .run(
              randomUUID(),
              a,
              b,
              String(edge.label ?? "related to").slice(0, 100),
              "ai-extraction",
              Math.max(0, Math.min(1, Number(edge.confidence) || 0.5)),
              new Date().toISOString(),
            );
          if (inserted.changes) relationships++;
        }
      }
      const extractedEntities = result.entities ?? [];
      const entityIds = new Map<number, string>();
      for (let i = 0; i < extractedEntities.length; i++) {
        const entity = extractedEntities[i],
          supported = (result.mentions ?? []).some((m: any) => m.entityIndex === i && ids.has(m.memoryIndex));
        if (!supported) continue;
        entityIds.set(
          i,
          resolveOrCreateEntity(job.source_agent, {
            name: String(entity.name),
            type: String(entity.type ?? "concept"),
            description: entity.description,
            aliases: Array.isArray(entity.aliases) ? entity.aliases : [],
            confidence: Number(entity.confidence ?? 0.8),
          }).id,
        );
      }
      let entityLinks = 0;
      for (const mention of result.mentions ?? []) {
        const memoryId = ids.get(mention.memoryIndex),
          entityId = entityIds.get(mention.entityIndex);
        if (memoryId && entityId) {
          linkMemoryEntity(
            memoryId,
            entityId,
            String(mention.mention ?? ""),
            String(mention.role ?? "mentioned"),
            Number(mention.confidence ?? 0.8),
            jobId,
          );
          entityLinks++;
        }
      }
      db.prepare("UPDATE extraction_jobs SET status='approved',updated_at=? WHERE id=? AND status='review'").run(
        new Date().toISOString(),
        jobId,
      );
      return { ids: [...ids.values()], relationships, entities: entityIds.size, entityLinks };
    })();
    for (const id of saved.ids) {
      const row = db.prepare("SELECT title,content FROM memories WHERE id=?").get(id) as any;
      if (row) await index(job.source_agent, id, row.title, row.content);
    }
    return {
      ok: true,
      created: saved.ids.length,
      relationships: saved.relationships,
      entities: saved.entities,
      entityLinks: saved.entityLinks,
      rejected: (result.memories ?? []).length - saved.ids.length,
    };
  });
  app.post("/api/extract/:jobId/reject", async (req, reply) => {
    const { jobId } = req.params as { jobId: string };
    const job = db.prepare("SELECT status FROM extraction_jobs WHERE id=?").get(jobId) as any;
    if (!job) return reply.code(404).send({ error: "not_found" });
    if (job.status !== "review") return reply.code(409).send({ error: "invalid_state", status: job.status });
    db.prepare("UPDATE extraction_jobs SET status='rejected',updated_at=? WHERE id=? AND status='review'").run(
      new Date().toISOString(),
      jobId,
    );
    return { ok: true, rejected: true };
  });
  app.post("/api/relationships/:id/review", async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = z.object({ status: z.enum(["accepted", "rejected"]) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "validation_error" });
    const r = db.prepare("UPDATE relationships SET status=? WHERE id=? AND status='suggested'").run(b.data.status, id);
    if (!r.changes) return reply.code(404).send({ error: "not_found" });
    return { ok: true };
  });
  app.post("/api/relationships", async (req, reply) => {
    const b = z
      .object({
        sourceId: z.string().uuid(),
        targetId: z.string().uuid(),
        label: z.string().min(1).max(100).default("related to"),
      })
      .refine((x) => x.sourceId !== x.targetId)
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "validation_error" });
    const exists = db
      .prepare("SELECT COUNT(*) n FROM memories WHERE id IN (?,?)")
      .get(b.data.sourceId, b.data.targetId) as any;
    if (exists.n !== 2) return reply.code(404).send({ error: "memory_not_found" });
    const prior = db
      .prepare(
        "SELECT id,status FROM relationships WHERE (source_id=? AND target_id=?) OR (source_id=? AND target_id=?)",
      )
      .get(b.data.sourceId, b.data.targetId, b.data.targetId, b.data.sourceId) as any;
    if (prior) {
      if (prior.status !== "accepted")
        db.prepare("UPDATE relationships SET status='accepted' WHERE id=?").run(prior.id);
      return { ok: true, relationshipId: prior.id, status: "accepted", existing: true };
    }
    const id = randomUUID();
    db.prepare(
      "INSERT INTO relationships(id,source_id,target_id,relationship,created_by,status,confidence,created_at) VALUES(?,?,?,?,'owner','accepted',1,?)",
    ).run(id, b.data.sourceId, b.data.targetId, b.data.label, new Date().toISOString());
    return reply.code(201).send({ ok: true, relationshipId: id, status: "accepted" });
  });
  app.get("/api/v1/amendments/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = (req as Req).agentId!;
    const row = db
      .prepare(
        "SELECT a.id,a.memory_id memoryId,a.status,a.change_note changeNote,a.created_at createdAt,a.reviewed_at reviewedAt,a.proposal_json proposal FROM memory_amendments a JOIN memories m ON m.id=a.memory_id WHERE a.id=? AND (m.agent_id=? OR json_extract(m.metadata_json,'$.shared')=1)",
      )
      .get(id, agent) as any;
    if (!row) return reply.code(404).send({ error: "not_found" });
    return { ...row, proposal: JSON.parse(row.proposal) };
  });
  app.get("/api/v1/health", async (req) => ({ ok: true, agent: (req as Req).agentId }));
  app.post("/api/v1/memories", async (req, reply) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "validation_error", details: parsed.error.flatten() });
    const checked = checkFields(parsed.data.type, parsed.data.fields);
    if ("error" in checked) return reply.code(400).send(checked.error);
    const v = { data: { ...parsed.data, fields: checked.fields } };
    const agent = (req as Req).agentId!;
    const existing = v.data.external_id
      ? (db.prepare("SELECT * FROM memories WHERE agent_id=? AND external_id=?").get(agent, v.data.external_id) as any)
      : undefined;
    if (existing) {
      const proposal = preserveAgentMetadata(existing, {
        type: v.data.type,
        title: v.data.title,
        content: v.data.content,
        tags: v.data.tags,
        fields: v.data.fields,
        confidence: v.data.confidence,
        metadata: v.data.metadata,
        status: v.data.status,
      });
      const result = proposeAmendment(
        existing.id,
        agent,
        "agent",
        proposal,
        existing.updated_at,
        "Agent POST upsert proposed as amendment",
      );
      return reply.code(202).send({
        ok: true,
        memoryId: existing.id,
        created: false,
        status: "pending_review",
        amendmentId: result.id,
        conflictDetected: result.conflict,
      });
    }
    const out = save(agent, v.data);
    await index(agent, out.id, v.data.title, v.data.content);
    return reply.code(201).send({ ok: true, memoryId: out.id, created: true });
  });
  app.post("/api/v1/memories/batch", async (req, reply) => {
    const v = z.object({ memories: z.array(schema).min(1).max(100) }).safeParse(req.body);
    if (!v.success) return reply.code(400).send({ error: "validation_error", details: v.error.flatten() });
    for (let i = 0; i < v.data.memories.length; i++) {
      const checked = checkFields(v.data.memories[i].type, v.data.memories[i].fields);
      if ("error" in checked) return reply.code(400).send({ ...checked.error, index: i });
      v.data.memories[i].fields = checked.fields;
    }
    const agent = (req as Req).agentId!;
    const out = db.transaction((items: z.infer<typeof schema>[]) =>
      items.map((x) => {
        const existing = x.external_id
          ? (db.prepare("SELECT * FROM memories WHERE agent_id=? AND external_id=?").get(agent, x.external_id) as any)
          : undefined;
        if (existing) {
          const proposal = preserveAgentMetadata(existing, {
            type: x.type,
            title: x.title,
            content: x.content,
            tags: x.tags,
            fields: x.fields,
            confidence: x.confidence,
            metadata: x.metadata,
            status: x.status,
          });
          const result = proposeAmendment(
            existing.id,
            agent,
            "agent",
            proposal,
            existing.updated_at,
            "Agent batch upsert proposed as amendment",
          );
          return {
            id: existing.id,
            created: false,
            status: "pending_review",
            amendmentId: result.id,
            conflictDetected: result.conflict,
          };
        }
        return { ...save(agent, x), status: "created" };
      }),
    )(v.data.memories);
    for (let i = 0; i < out.length; i++)
      if (out[i].created) await index(agent, out[i].id, v.data.memories[i].title, v.data.memories[i].content);
    return {
      ok: true,
      count: out.filter((x) => x.created).length,
      proposed: out.filter((x) => !x.created).length,
      results: out,
    };
  });
  app.get("/api/v1/memories/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = (req as Req).agentId!;
    const row = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    if (!row || (row.agent_id !== agent && !isShared(row))) return reply.code(404).send({ error: "not_found" });
    return { memory: present(row) };
  });
  app.patch("/api/v1/memories/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = (req as Req).agentId!;
    const old = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    if (!old || (old.agent_id !== agent && !isShared(old))) return reply.code(404).send({ error: "not_found" });
    const p = schema.partial().safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "validation_error", details: p.error.flatten() });
    if (p.data.fields !== undefined) {
      const checked = checkFields(p.data.type ?? old.type, p.data.fields);
      if ("error" in checked) return reply.code(400).send(checked.error);
      p.data.fields = checked.fields;
    }
    const proposal = preserveAgentMetadata(old, { ...p.data });
    if (!Object.keys(proposal).length) return reply.code(400).send({ error: "empty_amendment" });
    const result = proposeAmendment(id, agent, "agent", proposal, old.updated_at, "Agent-proposed amendment");
    return reply
      .code(202)
      .send({ ok: true, status: "pending_review", amendmentId: result.id, conflictDetected: result.conflict });
  });
  app.delete("/api/v1/memories/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = (req as Req).agentId!;
    const old = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
    if (!old || (old.agent_id !== agent && !isShared(old))) return reply.code(404).send({ error: "not_found" });
    if (isShared(old) && old.agent_id !== agent)
      return reply
        .code(403)
        .send({ error: "owner_action_required", message: "Shared memories can only be archived by the owner." });
    if (old.status !== "archived") {
      if (!(db.prepare("SELECT COUNT(*) n FROM memory_versions WHERE memory_id=?").get(id) as any).n)
        recordVersion(old, agent, "agent", "baseline", "Initial snapshot captured before archive");
      const now = new Date().toISOString();
      const metadata = { ...present(old).metadata, archivedAt: now };
      db.prepare("UPDATE memories SET status='archived',metadata_json=?,updated_at=? WHERE id=?").run(
        JSON.stringify(metadata),
        now,
        id,
      );
      const archived = db.prepare("SELECT * FROM memories WHERE id=?").get(id) as any;
      recordVersion(archived, agent, "agent", "archived", "Agent archived memory", old);
    }
    return { ok: true, archived: true };
  });
  app.post("/api/v1/search/evaluate", async (req, reply) => {
    const b = z
      .object({
        cases: z
          .array(z.object({ query: z.string().min(1).max(500), relevantIds: z.array(z.string().uuid()).min(1) }))
          .min(1)
          .max(100),
        k: z.number().int().min(1).max(50).default(10),
      })
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "validation_error", details: b.error.flatten() });
    const agent = (req as Req).agentId!,
      rows: any[] = [];
    for (const item of b.data.cases) {
      const found = await hybridSearch(agent, item.query, Math.max(b.data.k, 20)),
        relevant = new Set(item.relevantIds);
      const ranked = found.results.slice(0, b.data.k),
        hits = ranked.filter((memory) => relevant.has(memory.id)).length;
      const first = ranked.findIndex((memory) => relevant.has(memory.id));
      const dcg = ranked.reduce(
        (sum, memory, index) => sum + (relevant.has(memory.id) ? 1 / Math.log2(index + 2) : 0),
        0,
      );
      const ideal = Array.from(
        { length: Math.min(relevant.size, b.data.k) },
        (_, index) => 1 / Math.log2(index + 2),
      ).reduce((a, v) => a + v, 0);
      rows.push({
        query: item.query,
        mode: found.mode,
        precisionAtK: hits / b.data.k,
        recallAtK: hits / relevant.size,
        reciprocalRank: first < 0 ? 0 : 1 / (first + 1),
        ndcgAtK: ideal ? dcg / ideal : 0,
        returned: ranked.length,
        relevantFound: hits,
      });
    }
    const mean = (key: string) => rows.reduce((sum, row) => sum + row[key], 0) / rows.length;
    return {
      k: b.data.k,
      cases: rows,
      summary: {
        queries: rows.length,
        meanPrecisionAtK: mean("precisionAtK"),
        meanRecallAtK: mean("recallAtK"),
        meanReciprocalRank: mean("reciprocalRank"),
        meanNdcgAtK: mean("ndcgAtK"),
      },
    };
  });
  app.post("/api/v1/search", async (req) => {
    const agent = (req as Req).agentId!;
    const b = z
      .object({ query: z.string().min(1).max(500), limit: z.number().int().min(1).max(100).default(20) })
      .parse(req.body);
    return { query: b.query, ...(await hybridSearch(agent, b.query, b.limit)) };
  });
  app.post("/api/v1/recall", async (req) => {
    const agent = (req as Req).agentId!;
    const b = z
      .object({ query: z.string().min(1).max(2000), limit: z.number().int().min(1).max(40).default(12) })
      .parse(req.body);
    const result = await hybridSearch(agent, b.query, b.limit);
    return { query: b.query, mode: result.mode, memories: result.results };
  });
  app.post("/api/v1/relationships", async (req, reply) => {
    const b = z
      .object({
        source_id: z.string().uuid(),
        target_id: z.string().uuid(),
        relationship: z.string().min(1).max(100).default("related to"),
      })
      .refine((x) => x.source_id !== x.target_id)
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "validation_error" });
    const exists = db
      .prepare(
        "SELECT COUNT(*) n FROM memories WHERE (agent_id=? OR json_extract(metadata_json,'$.shared')=1) AND id IN (?,?)",
      )
      .get((req as Req).agentId!, b.data.source_id, b.data.target_id) as any;
    if (exists.n !== 2) return reply.code(404).send({ error: "memory_not_found" });
    const id = randomUUID();
    db.prepare(
      "INSERT OR IGNORE INTO relationships(id,source_id,target_id,relationship,created_by,status,created_at) VALUES(?,?,?,?,?,'suggested',?)",
    ).run(id, b.data.source_id, b.data.target_id, b.data.relationship, (req as Req).agentId!, new Date().toISOString());
    return reply.code(201).send({ ok: true, relationshipId: id, status: "suggested" });
  });
  app.post("/api/answer", async (req, reply) => {
    const b = z
      .object({ query: z.string().min(1).max(2000), limit: z.number().int().min(1).max(20).default(10) })
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "validation_error" });
    return groundedAnswer(null, b.data.query, b.data.limit);
  });
  app.post("/api/v1/recall/answer", async (req, reply) => {
    const agent = (req as Req).agentId!;
    const b = z
      .object({ query: z.string().min(1).max(2000), limit: z.number().int().min(1).max(20).default(10) })
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "validation_error" });
    return groundedAnswer(agent, b.data.query, b.data.limit);
  });
  app.get("/api/v1/agents", async (req) => {
    const agent = (req as Req).agentId!;
    return {
      agents: db
        .prepare(
          "SELECT agent_id id,COUNT(*) memoryCount,MAX(updated_at) lastActive FROM memories WHERE agent_id=? GROUP BY agent_id",
        )
        .all(agent),
    };
  });
  app.get("/api/templates", async () => ({ templates: MEMORY_TEMPLATES }));
  app.get("/api/v1/templates", async () => ({ templates: MEMORY_TEMPLATES }));
  registerTopicRoutes(app);
  await registerEntityRoutes(app);
}
