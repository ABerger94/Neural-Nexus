// Topic maps: groups active memories into themes so the graph can show them as areas.
//
// Each rebuild:
//  1. builds a vector per memory: cached embeddings when every memory has one for the active model,
//     otherwise TF-IDF keyword vectors (title, tags and template fields weighted above body text);
//  2. clusters them with spherical k-means (seeded, so the same data gives the same topics), choosing
//     the number of topics by simplified silhouette unless the caller sets it;
//  3. names each cluster after a tag most of its memories share, else its most distinctive keywords,
//     or asks the configured chat model for a short name when AI naming is enabled;
//  4. reuses a previous topic (id, colour and any name the owner set) when a new cluster overlaps
//     it by at least half, so rebuilding does not churn the map.
// Assignments the owner made by hand are pinned: those memories are left out of clustering and
// keep their topic.

import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "./db.js";
import { activeEmbedding, chatConfigured, chatJson } from "./ai.js";
import { fieldsText, type MemoryFields } from "./templates.js";

export const TOPIC_COLORS = [
  "#65c9df",
  "#a6a4ff",
  "#efa17d",
  "#69d8bb",
  "#e7a5c7",
  "#e8c27d",
  "#91a9e8",
  "#8bc4a8",
  "#c2a0f4",
  "#e59e9e",
  "#7fd1a0",
  "#d4b483",
  "#9ec9f0",
  "#f0a8a0",
];
const MAX_MEMORIES = 3000,
  MAX_VOCAB = 5000,
  OTHER_NAME = "Other";

const STOPWORDS = new Set(
  `the and for are but not you all any can had her was one our out day get has him his how man new now old see two way who
boy did its let put say she too use that with have this will your from they know want been good much some time very when come
here just like long make many more only over such take than them well were what about after again also back because before
being between both could each even first into most must other should still their there these those through under until upon
which while would whom within without yet into onto then there's it's i'm i've we're they're don't doesn't didn't won't can't
isn't aren't wasn't weren't hasn't haven't hadn't shouldn't wouldn't couldn't via per etc may might shall need needs using used
uses use thing things something anything everything nothing really quite just maybe also lot lots get got getting make made
said says say going gone went goes done does doing memory memories note notes`.split(/\s+/),
);

const parse = <T>(s: string | null | undefined, f: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : f;
  } catch {
    return f;
  }
};
const tokenize = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]*[\p{L}\p{N}]/gu) ?? []).filter(
    (t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d+$/.test(t),
  );

type MemoryRow = {
  id: string;
  type: string;
  title: string;
  content: string;
  tags_json: string;
  fields_json: string;
};
type Doc = { id: string; tags: string[]; counts: Map<string, number> };

function buildDocs(rows: MemoryRow[]): Doc[] {
  return rows.map((row) => {
    const counts = new Map<string, number>();
    const add = (text: string, weight: number) => {
      for (const t of tokenize(text)) counts.set(t, (counts.get(t) ?? 0) + weight);
    };
    const tags = parse<string[]>(row.tags_json, [])
      .map((t) => String(t).trim())
      .filter(Boolean);
    add(row.title, 2);
    add(row.content, 1);
    add(tags.join(" "), 3);
    add(fieldsText(row.type, parse<MemoryFields>(row.fields_json, {})), 1);
    return { id: row.id, tags, counts };
  });
}

/** TF-IDF weights per document (sparse), plus document frequencies. */
function tfidf(docs: Doc[]) {
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.counts.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const n = docs.length;
  const weights = docs.map((d) => {
    const w = new Map<string, number>();
    let norm = 0;
    for (const [t, c] of d.counts) {
      const v = (1 + Math.log(c)) * Math.log(1 + n / (df.get(t) ?? 1));
      w.set(t, v);
      norm += v * v;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [t, v] of w) w.set(t, v / norm);
    return w;
  });
  return { df, weights };
}

/** A unit-length vector: sparse (keyword weights) when idx is set, dense (embeddings) otherwise. */
export type Vec = { idx: Int32Array | null; val: Float32Array };
function normalizeDense(v: Float32Array) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n);
  if (n) for (let i = 0; i < v.length; i++) v[i] /= n;
  return n > 0;
}
/** Dot product of a vector with a dense centroid. */
function dot(v: Vec, c: Float32Array) {
  let s = 0;
  if (v.idx) for (let i = 0; i < v.idx.length; i++) s += v.val[i] * c[v.idx[i]];
  else for (let i = 0; i < v.val.length; i++) s += v.val[i] * c[i];
  return s;
}
function addInto(c: Float32Array, v: Vec) {
  if (v.idx) for (let i = 0; i < v.idx.length; i++) c[v.idx[i]] += v.val[i];
  else for (let i = 0; i < v.val.length; i++) c[i] += v.val[i];
}
function centroidOf(vectors: Vec[], members: number[], dim: number) {
  const c = new Float32Array(dim);
  for (const i of members) addInto(c, vectors[i]);
  normalizeDense(c);
  return c;
}
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const dense = (v: Vec, dim: number) => {
  const c = new Float32Array(dim);
  addInto(c, v);
  return c;
};

/** Spherical k-means (cosine) with k-means++ seeding. Vectors must be unit length. */
export function kmeans(
  vectors: Vec[],
  dim: number,
  k: number,
  seed = 42,
  iterations = 25,
): { assignment: number[]; centroids: Float32Array[] } {
  const n = vectors.length;
  if (!n) return { assignment: [], centroids: [] };
  k = Math.max(1, Math.min(k, n));
  const random = mulberry32(seed);
  const centroids: Float32Array[] = [dense(vectors[Math.floor(random() * n)], dim)];
  const best = new Float64Array(n).fill(Infinity);
  while (centroids.length < k) {
    const last = centroids[centroids.length - 1];
    let total = 0;
    for (let i = 0; i < n; i++) {
      best[i] = Math.min(best[i], Math.max(0, 1 - dot(vectors[i], last)));
      total += best[i] * best[i];
    }
    if (!total) break; // every point coincides with a centroid already
    let r = random() * total,
      pick = n - 1;
    for (let i = 0; i < n; i++) {
      r -= best[i] * best[i];
      if (r <= 0) {
        pick = i;
        break;
      }
    }
    centroids.push(dense(vectors[pick], dim));
  }
  const assignment = new Array<number>(n).fill(-1);
  for (let iter = 0; iter < iterations; iter++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let bestC = 0,
        bestS = -Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const s = dot(vectors[i], centroids[c]);
        if (s > bestS) {
          bestS = s;
          bestC = c;
        }
      }
      if (assignment[i] !== bestC) {
        assignment[i] = bestC;
        changed = true;
      }
    }
    if (!changed && iter > 0) break;
    const sums = centroids.map(() => new Float32Array(dim)),
      counts = new Array(centroids.length).fill(0);
    for (let i = 0; i < n; i++) {
      addInto(sums[assignment[i]], vectors[i]);
      counts[assignment[i]]++;
    }
    for (let c = 0; c < centroids.length; c++) if (counts[c] && normalizeDense(sums[c])) centroids[c] = sums[c];
  }
  return { assignment, centroids };
}

/** Runs k-means from several seeds and keeps the tightest result (highest total similarity). */
export function bestKmeans(vectors: Vec[], dim: number, k: number, restarts = 6) {
  let best: ReturnType<typeof kmeans> | null = null,
    bestFit = -Infinity;
  for (let r = 0; r < restarts; r++) {
    const result = kmeans(vectors, dim, k, 42 + r * 7919);
    let fit = 0;
    for (let i = 0; i < vectors.length; i++) fit += dot(vectors[i], result.centroids[result.assignment[i]]);
    if (fit > bestFit + 1e-9) {
      bestFit = fit;
      best = result;
    }
  }
  return best!;
}

/**
 * Simplified silhouette: for each point, compare similarity to its own centroid with the best
 * other centroid. Ranges from -1 to 1; higher means tighter, better separated clusters.
 */
function simplifiedSilhouette(vectors: Vec[], assignment: number[], centroids: Float32Array[]) {
  if (centroids.length < 2) return -1;
  let total = 0;
  for (let i = 0; i < vectors.length; i++) {
    const own = 1 - dot(vectors[i], centroids[assignment[i]]);
    let other = Infinity;
    for (let c = 0; c < centroids.length; c++)
      if (c !== assignment[i]) other = Math.min(other, 1 - dot(vectors[i], centroids[c]));
    const denom = Math.max(own, other);
    total += denom > 0 ? (other - own) / denom : 0;
  }
  return total / vectors.length;
}

const MAX_TOPICS = 15,
  TOPIC_COUNT_TOLERANCE = 0.02,
  SELECTION_SAMPLE = 400;
/** Picks the number of topics with the best simplified silhouette, on a sample for large sets. */
export function chooseTopicCount(vectors: Vec[], dim: number): number {
  const n = vectors.length;
  const maxK = Math.max(2, Math.min(MAX_TOPICS, Math.floor(n / 2)));
  if (maxK <= 2) return 2;
  let sample = vectors;
  if (n > SELECTION_SAMPLE) {
    const random = mulberry32(7);
    const picked = new Set<number>();
    while (picked.size < SELECTION_SAMPLE) picked.add(Math.floor(random() * n));
    sample = [...picked].sort((a, b) => a - b).map((i) => vectors[i]);
  }
  const minSize = sample.length >= 9 ? 3 : 2;
  const scores: { k: number; score: number }[] = [];
  for (let k = 2; k <= maxK; k++) {
    const { assignment, centroids } = bestKmeans(sample, dim, k);
    // Tiny clusters score well but are not useful topics: penalise the share of memories in them.
    const sizes = new Map<number, number>();
    for (const c of assignment) sizes.set(c, (sizes.get(c) ?? 0) + 1);
    const stranded = [...sizes.values()].filter((x) => x < minSize).reduce((a, b) => a + b, 0);
    scores.push({ k, score: simplifiedSilhouette(sample, assignment, centroids) - stranded / sample.length });
  }
  // Prefer fewer, broader topics when the scores are close.
  const best = Math.max(...scores.map((s) => s.score));
  return scores.find((s) => s.score >= best - TOPIC_COUNT_TOLERANCE)!.k;
}
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type Cluster = { memberIds: string[]; keywords: string[]; name: string; description: string | null };

function describeClusters(groups: Doc[][], weights: Map<string, Map<string, number>>, docCount: number): Cluster[] {
  // Global mean weight per term, so labels favour terms distinctive to the cluster.
  const global = new Map<string, number>();
  for (const w of weights.values()) for (const [t, v] of w) global.set(t, (global.get(t) ?? 0) + v / docCount);
  return groups.map((docs) => {
    const sum = new Map<string, number>(),
      present = new Map<string, number>();
    for (const d of docs)
      for (const [t, v] of weights.get(d.id) ?? []) {
        sum.set(t, (sum.get(t) ?? 0) + v / docs.length);
        present.set(t, (present.get(t) ?? 0) + 1);
      }
    const minPresence = docs.length >= 3 ? 2 : 1;
    const keywords = [...sum.entries()]
      .filter(([t]) => (present.get(t) ?? 0) >= minPresence)
      .map(([t, v]) => [t, v - (global.get(t) ?? 0)] as const)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([t]) => t);
    const tagCounts = new Map<string, { label: string; count: number }>();
    for (const d of docs)
      for (const tag of new Set(d.tags.map((t) => t.toLowerCase()))) {
        const original = d.tags.find((t) => t.toLowerCase() === tag) ?? tag;
        tagCounts.set(tag, { label: original, count: (tagCounts.get(tag)?.count ?? 0) + 1 });
      }
    const sharedTag = [...tagCounts.values()]
      .filter((t) => t.count >= 2 && t.count / docs.length >= 0.6)
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))[0];
    const name = sharedTag
      ? titleCase(sharedTag.label)
      : keywords.length
        ? keywords.slice(0, 2).map(titleCase).join(" & ")
        : "Untitled topic";
    return { memberIds: docs.map((d) => d.id), keywords, name: name.slice(0, 60), description: null };
  });
}

async function nameWithAI(clusters: Cluster[], titles: Map<string, string>) {
  const payload = clusters.map((c, index) => ({
    index,
    keywords: c.keywords,
    titles: c.memberIds.slice(0, 12).map((id) => titles.get(id) ?? ""),
  }));
  const result = await chatJson<{ topics?: { index?: unknown; name?: unknown; description?: unknown }[] }>(
    'You name groups of personal notes. For each group, return a short topic name (1-4 words, Title Case, no quotes or emoji) that describes what the notes have in common, like "Health", "House Move" or "Neural Nexus Development", and a one-sentence description. Base names only on the supplied titles and keywords. Return JSON: {"topics":[{"index":0,"name":"...","description":"..."}]}.',
    JSON.stringify({ groups: payload }),
  );
  let named = 0;
  for (const t of Array.isArray(result.topics) ? result.topics : []) {
    const i = Number(t.index);
    const name = String(t.name ?? "")
      .replace(/["\n\r]/g, "")
      .trim()
      .slice(0, 60);
    if (!Number.isInteger(i) || !clusters[i] || !name) continue;
    clusters[i].name = name;
    clusters[i].description = t.description ? String(t.description).trim().slice(0, 240) || null : null;
    named++;
  }
  return named;
}

export type RebuildOptions = { count?: number; useAI?: boolean };
export type RebuildResult = {
  method: "embeddings" | "keywords";
  topicCount: number;
  assigned: number;
  pinned: number;
  aiNamed: number;
  aiError?: string;
};

export async function rebuildTopics(options: RebuildOptions = {}): Promise<RebuildResult> {
  const pinnedRows = db
    .prepare(
      "SELECT mt.memory_id,mt.topic_id FROM memory_topics mt JOIN topics t ON t.id=mt.topic_id WHERE mt.pinned=1",
    )
    .all() as { memory_id: string; topic_id: string }[];
  const pinnedIds = new Set(pinnedRows.map((r) => r.memory_id));
  const rows = (
    db
      .prepare(
        "SELECT id,type,title,content,tags_json,fields_json FROM memories WHERE status='active' ORDER BY updated_at DESC LIMIT ?",
      )
      .all(MAX_MEMORIES) as MemoryRow[]
  ).filter((r) => !pinnedIds.has(r.id));
  const docs = buildDocs(rows);
  const { df, weights } = tfidf(docs);
  const weightById = new Map(docs.map((d, i) => [d.id, weights[i]]));
  const titles = new Map(rows.map((r) => [r.id, r.title]));

  // Prefer embeddings when every memory has one for the active model; otherwise use keywords.
  const { provider, model } = activeEmbedding();
  const embeddings = new Map<string, number[]>();
  if (model && rows.length) {
    const cached = db
      .prepare("SELECT memory_id,vector_json FROM embedding_cache WHERE provider=? AND model=?")
      .all(provider, model) as { memory_id: string; vector_json: string }[];
    const wanted = new Set(rows.map((r) => r.id));
    for (const c of cached)
      if (wanted.has(c.memory_id)) embeddings.set(c.memory_id, parse<number[]>(c.vector_json, []));
  }
  const method: RebuildResult["method"] =
    rows.length && embeddings.size === rows.length && [...embeddings.values()].every((v) => v.length)
      ? "embeddings"
      : "keywords";

  const vocab =
    method === "keywords"
      ? [...df.entries()]
          .filter(([, n]) => n >= 2)
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .slice(0, MAX_VOCAB)
          .map(([t]) => t)
      : [];
  const vocabIndex = new Map(vocab.map((t, i) => [t, i]));
  const clusterable: Doc[] = [],
    vectors: Vec[] = [],
    leftovers: Doc[] = [];
  const dim = method === "embeddings" ? (embeddings.values().next().value?.length ?? 0) : vocab.length;
  docs.forEach((d, i) => {
    let v: Vec;
    if (method === "embeddings") {
      const values = Float32Array.from(embeddings.get(d.id)!);
      if (values.length !== dim || !normalizeDense(values)) return leftovers.push(d);
      v = { idx: null, val: values };
    } else {
      const entries = [...weights[i]]
        .map(([t, w]) => [vocabIndex.get(t), w] as const)
        .filter((e): e is readonly [number, number] => e[0] !== undefined);
      const norm = Math.sqrt(entries.reduce((n, [, w]) => n + w * w, 0));
      if (!norm) return leftovers.push(d);
      v = { idx: Int32Array.from(entries.map((e) => e[0])), val: Float32Array.from(entries.map((e) => e[1] / norm)) };
    }
    clusterable.push(d);
    vectors.push(v);
  });

  let groups: Doc[][] = [];
  if (clusterable.length >= 3) {
    const k = options.count ?? chooseTopicCount(vectors, dim);
    const { assignment } = bestKmeans(vectors, dim, k);
    const byCluster = new Map<number, number[]>();
    assignment.forEach((c, i) => byCluster.set(c, [...(byCluster.get(c) ?? []), i]));
    // Single-memory clusters are noise: move each to its closest real cluster if it is similar
    // enough, otherwise to "Other".
    const centroids = new Map(
      [...byCluster.entries()].filter(([, m]) => m.length >= 2).map(([c, m]) => [c, centroidOf(vectors, m, dim)]),
    );
    for (const [c, members] of byCluster)
      if (members.length < 2) {
        for (const i of members) {
          let bestC = -1,
            bestS = method === "embeddings" ? 0.5 : 0.15;
          for (const [bc, cv] of centroids) {
            const s = dot(vectors[i], cv);
            if (s > bestS) {
              bestS = s;
              bestC = bc;
            }
          }
          if (bestC >= 0) byCluster.get(bestC)!.push(i);
          else leftovers.push(clusterable[i]);
        }
        byCluster.delete(c);
      }
    groups = [...byCluster.values()]
      .filter((m) => m.length)
      .map((m) => m.map((i) => clusterable[i]))
      .sort((a, b) => b.length - a.length);
  } else leftovers.push(...clusterable);

  const clusters = describeClusters(groups, weightById, Math.max(1, docs.length));
  let aiNamed = 0,
    aiError: string | undefined;
  if (clusters.length && options.useAI !== false && chatConfigured()) {
    try {
      aiNamed = await nameWithAI(clusters, titles);
    } catch (error) {
      aiError = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    }
  }
  if (leftovers.length && groups.length)
    clusters.push({ memberIds: leftovers.map((d) => d.id), keywords: [], name: OTHER_NAME, description: null });

  const now = new Date().toISOString();
  db.transaction(() => {
    const oldTopics = db.prepare("SELECT * FROM topics").all() as any[];
    const oldMembers = new Map<string, Set<string>>();
    for (const r of db.prepare("SELECT memory_id,topic_id FROM memory_topics WHERE pinned=0").all() as any[])
      oldMembers.set(r.topic_id, (oldMembers.get(r.topic_id) ?? new Set()).add(r.memory_id));
    const keep = new Set(pinnedRows.map((r) => r.topic_id));
    db.prepare("DELETE FROM memory_topics WHERE pinned=0").run();

    // Match new clusters to old topics by membership overlap (Jaccard >= 0.5), largest first.
    const used = new Set<string>();
    const matches = clusters.map((c) => {
      const members = new Set(c.memberIds);
      let best: any = null,
        bestScore = 0.5;
      for (const t of oldTopics) {
        if (used.has(t.id)) continue;
        const old = oldMembers.get(t.id);
        if (!old?.size) continue;
        let common = 0;
        for (const id of members) if (old.has(id)) common++;
        const score = common / (members.size + old.size - common);
        if (score >= bestScore) {
          bestScore = score;
          best = t;
        }
      }
      if (best) used.add(best.id);
      return best;
    });
    const colorsInUse = new Set(oldTopics.filter((t) => keep.has(t.id) || used.has(t.id)).map((t) => t.color));
    const nextColor = () => {
      const free =
        TOPIC_COLORS.find((c) => !colorsInUse.has(c)) ?? TOPIC_COLORS[colorsInUse.size % TOPIC_COLORS.length];
      colorsInUse.add(free);
      return free;
    };
    const takenNames = new Set(
      oldTopics.filter((t) => keep.has(t.id) && !used.has(t.id)).map((t) => String(t.name).toLowerCase()),
    );
    const uniqueName = (name: string) => {
      let candidate = name,
        n = 2;
      while (takenNames.has(candidate.toLowerCase())) candidate = `${name} (${n++})`;
      takenNames.add(candidate.toLowerCase());
      return candidate;
    };
    const insertMember = db.prepare(
      "INSERT INTO memory_topics(memory_id,topic_id,score,pinned,assigned_at) VALUES(?,?,NULL,0,?) ON CONFLICT(memory_id) DO NOTHING",
    );
    clusters.forEach((c, i) => {
      const old = matches[i];
      let id: string;
      if (old) {
        id = old.id;
        const locked = old.name_locked === 1;
        db.prepare("UPDATE topics SET name=?,description=?,keywords_json=?,method=?,updated_at=? WHERE id=?").run(
          locked ? old.name : uniqueName(c.name),
          locked ? old.description : c.description,
          JSON.stringify(c.keywords),
          method,
          now,
          id,
        );
        if (locked) takenNames.add(String(old.name).toLowerCase());
      } else {
        id = randomUUID();
        db.prepare(
          "INSERT INTO topics(id,name,description,color,keywords_json,name_locked,method,created_at,updated_at) VALUES(?,?,?,?,?,0,?,?,?)",
        ).run(id, uniqueName(c.name), c.description, nextColor(), JSON.stringify(c.keywords), method, now, now);
      }
      for (const memoryId of c.memberIds) insertMember.run(memoryId, id, now);
    });
    // Remove old topics that no longer have members and hold no pinned memories.
    for (const t of oldTopics)
      if (!used.has(t.id) && !keep.has(t.id)) db.prepare("DELETE FROM topics WHERE id=?").run(t.id);
  })();

  return {
    method,
    topicCount: clusters.length,
    assigned: clusters.reduce((n, c) => n + c.memberIds.length, 0),
    pinned: pinnedIds.size,
    aiNamed,
    ...(aiError ? { aiError } : {}),
  };
}

export function listTopics() {
  const topics = db
    .prepare(
      `SELECT t.*,
        (SELECT COUNT(*) FROM memory_topics mt JOIN memories m ON m.id=mt.memory_id WHERE mt.topic_id=t.id AND m.status='active') memory_count,
        (SELECT COUNT(*) FROM memory_topics mt WHERE mt.topic_id=t.id AND mt.pinned=1) pinned_count
       FROM topics t ORDER BY memory_count DESC, t.name`,
    )
    .all() as any[];
  const unassigned = (
    db
      .prepare(
        "SELECT COUNT(*) n FROM memories m WHERE m.status='active' AND NOT EXISTS (SELECT 1 FROM memory_topics mt WHERE mt.memory_id=m.id)",
      )
      .get() as any
  ).n as number;
  return {
    topics: topics.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      color: t.color,
      keywords: parse<string[]>(t.keywords_json, []),
      nameLocked: t.name_locked === 1,
      method: t.method,
      memoryCount: t.memory_count,
      pinnedCount: t.pinned_count,
      updatedAt: t.updated_at,
    })),
    unassigned,
  };
}

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** Owner-only routes; they sit under /api/ and so are gated by ENABLE_LOCAL_WORKSPACE_ROUTES. */
export function registerTopicRoutes(app: FastifyInstance) {
  app.get("/api/topics", async () => listTopics());
  app.post("/api/topics/rebuild", async (req, reply) => {
    const b = z
      .object({ count: z.number().int().min(2).max(30).optional(), useAI: z.boolean().default(true) })
      .safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: "validation_error", details: b.error.flatten() });
    const result = await rebuildTopics(b.data);
    return { ok: true, ...result, ...listTopics() };
  });
  app.post("/api/topics", async (req, reply) => {
    const b = z
      .object({
        name: z.string().trim().min(1).max(60),
        description: z.string().max(240).optional(),
        color: hexColor.optional(),
      })
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "validation_error", details: b.error.flatten() });
    if (db.prepare("SELECT 1 FROM topics WHERE lower(name)=lower(?)").get(b.data.name))
      return reply.code(409).send({ error: "topic_exists", message: "A topic with that name already exists." });
    const used = new Set((db.prepare("SELECT color FROM topics").all() as any[]).map((t) => t.color));
    const id = randomUUID(),
      now = new Date().toISOString();
    db.prepare(
      "INSERT INTO topics(id,name,description,color,keywords_json,name_locked,method,created_at,updated_at) VALUES(?,?,?,?,'[]',1,'manual',?,?)",
    ).run(
      id,
      b.data.name,
      b.data.description ?? null,
      b.data.color ?? TOPIC_COLORS.find((c) => !used.has(c)) ?? TOPIC_COLORS[0],
      now,
      now,
    );
    return reply.code(201).send({ ok: true, topicId: id });
  });
  app.patch("/api/topics/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = z
      .object({
        name: z.string().trim().min(1).max(60).optional(),
        description: z.string().max(240).nullable().optional(),
        color: hexColor.optional(),
      })
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "validation_error", details: b.error.flatten() });
    const topic = db.prepare("SELECT * FROM topics WHERE id=?").get(id) as any;
    if (!topic) return reply.code(404).send({ error: "not_found" });
    if (b.data.name && db.prepare("SELECT 1 FROM topics WHERE lower(name)=lower(?) AND id<>?").get(b.data.name, id))
      return reply.code(409).send({ error: "topic_exists", message: "A topic with that name already exists." });
    // A name the owner sets is locked so later rebuilds keep it.
    db.prepare("UPDATE topics SET name=?,description=?,color=?,name_locked=?,updated_at=? WHERE id=?").run(
      b.data.name ?? topic.name,
      b.data.description !== undefined ? b.data.description : topic.description,
      b.data.color ?? topic.color,
      b.data.name ? 1 : topic.name_locked,
      new Date().toISOString(),
      id,
    );
    return { ok: true };
  });
  app.delete("/api/topics/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const r = db.prepare("DELETE FROM topics WHERE id=?").run(id);
    if (!r.changes) return reply.code(404).send({ error: "not_found" });
    return { ok: true };
  });
  app.put("/api/memories/:id/topic", async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = z.object({ topicId: z.string().nullable() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "validation_error" });
    if (!db.prepare("SELECT 1 FROM memories WHERE id=?").get(id)) return reply.code(404).send({ error: "not_found" });
    if (b.data.topicId === null) {
      db.prepare("DELETE FROM memory_topics WHERE memory_id=?").run(id);
      return { ok: true, topicId: null };
    }
    if (!db.prepare("SELECT 1 FROM topics WHERE id=?").get(b.data.topicId))
      return reply.code(404).send({ error: "topic_not_found" });
    db.prepare(
      "INSERT INTO memory_topics(memory_id,topic_id,score,pinned,assigned_at) VALUES(?,?,NULL,1,?) ON CONFLICT(memory_id) DO UPDATE SET topic_id=excluded.topic_id,pinned=1,assigned_at=excluded.assigned_at",
    ).run(id, b.data.topicId, new Date().toISOString());
    return { ok: true, topicId: b.data.topicId };
  });
}
