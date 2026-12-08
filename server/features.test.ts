import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "neural-nexus-features-"));
process.env.DATABASE_PATH = path.join(tempDir, "test.sqlite");
process.env.NODE_ENV = "test";
process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
const token = "features-agent-token-0123456789-abcdefghijkl";
process.env.AGENT_API_KEYS = JSON.stringify({ "agent-f": token });
for (const key of ["OPENROUTER_API_KEY", "GEMINI_API_KEY"]) delete process.env[key];

const { registerWorkspaceRoutes } = await import("./routes/workspace.js");
const { closeDatabase, db } = await import("./db.js");
const { normalizeFields } = await import("./templates.js");
const { kmeans, chooseTopicCount } = await import("./topics.js");
const app = Fastify();

before(async () => {
  await registerWorkspaceRoutes(app);
});
after(async () => {
  await app.close();
  closeDatabase();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const create = async (payload: Record<string, unknown>) => {
  const r = await app.inject({ method: "POST", url: "/api/memories", payload });
  assert.equal(r.statusCode, 201, r.body);
  return r.json().memoryId as string;
};
const getMemory = async (id: string) =>
  (await app.inject({ method: "GET", url: "/api/memories" })).json().memories.find((m: any) => m.id === id);

// ---------- Templates ----------

test("normalizeFields validates strictly and cleans leniently", () => {
  const ok = normalizeFields(
    "person",
    { role: " Engineer ", birthday: "--03-14", contact: "", organization: null },
    "strict",
  );
  assert.deepEqual(ok, { fields: { role: "Engineer", birthday: "--03-14" }, errors: [] });
  assert.deepEqual(normalizeFields("decision", { options: "A\n\nB\n", status: "Decided" }, "strict").fields, {
    options: ["A", "B"],
    status: "decided",
  });
  const bad = normalizeFields("person", { nickname: "Al", birthday: "March 3" }, "strict");
  assert.equal(bad.errors.length, 2);
  assert.match(bad.errors.join(" "), /Unknown field "nickname"/);
  assert.match(bad.errors.join(" "), /birthday must be a date/);
  assert.match(normalizeFields("decision", { status: "maybe" }, "strict").errors[0], /one of/);
  assert.match(normalizeFields("fact", { role: "x" }, "strict").errors[0], /no template/);
  assert.deepEqual(normalizeFields("person", { nickname: "Al", birthday: "March 3", role: "Chef" }, "lenient"), {
    fields: { role: "Chef" },
    errors: [],
  });
  assert.deepEqual(normalizeFields("fact", { role: "x" }, "lenient"), { fields: {}, errors: [] });
});

test("templates are listed for the UI and for agents", async () => {
  const local = await app.inject({ method: "GET", url: "/api/templates" });
  assert.equal(local.statusCode, 200);
  assert.deepEqual(
    local.json().templates.map((t: any) => t.type),
    ["person", "decision", "recipe", "project"],
  );
  const agent = await app.inject({
    method: "GET",
    url: "/api/v1/templates",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(agent.statusCode, 200);
});

test("memories store, validate, version and search template fields", async () => {
  const id = await create({
    type: "person",
    title: "Priya Raman",
    content: "Met at the climbing gym.",
    fields: { role: "Product designer", organization: "Lumen Labs", birthday: "1990-07-21" },
  });
  assert.deepEqual((await getMemory(id)).fields, {
    role: "Product designer",
    organization: "Lumen Labs",
    birthday: "1990-07-21",
  });

  const invalid = await app.inject({
    method: "POST",
    url: "/api/memories",
    payload: { type: "person", title: "Bad", content: "Bad", fields: { shoeSize: "9" } },
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error, "invalid_fields");

  const patched = await app.inject({
    method: "PATCH",
    url: `/api/memories/${id}`,
    payload: { fields: { role: "Design lead", organization: "Lumen Labs", birthday: "1990-07-21" } },
  });
  assert.equal(patched.statusCode, 200, patched.body);
  assert.equal((await getMemory(id)).fields.role, "Design lead");

  const badPatch = await app.inject({
    method: "PATCH",
    url: `/api/memories/${id}`,
    payload: { fields: { birthday: "soon" } },
  });
  assert.equal(badPatch.statusCode, 400);

  const versions = (await app.inject({ method: "GET", url: `/api/memories/${id}/versions` })).json().versions;
  assert.deepEqual(versions[0].changes.fields.to.role, "Design lead");
  assert.deepEqual(versions[0].changes.fields.from.role, "Product designer");

  // Field values are searchable even though they are not in the body text.
  const search = await app.inject({
    method: "POST",
    url: "/api/v1/search",
    headers: { authorization: `Bearer ${token}` },
    payload: { query: "Lumen", limit: 10 },
  });
  assert.equal(search.statusCode, 200);
  // The memory belongs to the local user, so agents only see it when shared.
  assert.ok(!search.json().results.some((m: any) => m.id === id));
  const share = await app.inject({
    method: "PATCH",
    url: `/api/memories/${id}`,
    payload: { metadata: { shared: true } },
  });
  assert.equal(share.statusCode, 200);
  const shared = await app.inject({
    method: "POST",
    url: "/api/v1/search",
    headers: { authorization: `Bearer ${token}` },
    payload: { query: "Lumen", limit: 10 },
  });
  assert.ok(shared.json().results.some((m: any) => m.id === id && m.fields.organization === "Lumen Labs"));

  // Reverting to the first version restores the original fields.
  const first = versions.find((v: any) => v.version === 1);
  const reverted = await app.inject({ method: "POST", url: `/api/memories/${id}/revert/${first.id}` });
  assert.equal(reverted.statusCode, 200);
  assert.equal((await getMemory(id)).fields.role, "Product designer");

  // Changing type drops fields that do not belong to the new template.
  const retyped = await app.inject({ method: "PATCH", url: `/api/memories/${id}`, payload: { type: "fact" } });
  assert.equal(retyped.statusCode, 200);
  assert.deepEqual((await getMemory(id)).fields, {});
});

test("agents write fields and propose field amendments", async () => {
  const headers = { authorization: `Bearer ${token}` };
  const created = await app.inject({
    method: "POST",
    url: "/api/v1/memories",
    headers,
    payload: {
      type: "decision",
      title: "Use SQLite",
      content: "We chose SQLite for local storage.",
      fields: { options: ["SQLite", "Postgres"], choice: "SQLite", status: "decided" },
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().memoryId;
  const read = await app.inject({ method: "GET", url: `/api/v1/memories/${id}`, headers });
  assert.deepEqual(read.json().memory.fields.options, ["SQLite", "Postgres"]);

  const badCreate = await app.inject({
    method: "POST",
    url: "/api/v1/memories/batch",
    headers,
    payload: {
      memories: [
        { title: "ok", content: "ok" },
        { type: "decision", title: "x", content: "x", fields: { status: "nope" } },
      ],
    },
  });
  assert.equal(badCreate.statusCode, 400);
  assert.equal(badCreate.json().index, 1);

  const badPatch = await app.inject({
    method: "PATCH",
    url: `/api/v1/memories/${id}`,
    headers,
    payload: { fields: { status: "nope" } },
  });
  assert.equal(badPatch.statusCode, 400);

  const proposal = await app.inject({
    method: "PATCH",
    url: `/api/v1/memories/${id}`,
    headers,
    payload: { fields: { options: ["SQLite", "Postgres"], choice: "SQLite", status: "revisited" } },
  });
  assert.equal(proposal.statusCode, 202);
  const review = await app.inject({
    method: "POST",
    url: `/api/amendments/${proposal.json().amendmentId}/review`,
    payload: { status: "approved" },
  });
  assert.equal(review.statusCode, 200, review.body);
  assert.equal((await getMemory(id)).fields.status, "revisited");
});

test("approved extraction candidates keep validated fields", async () => {
  const jobId = randomUUID(),
    now = new Date().toISOString();
  const result = {
    memories: [
      {
        type: "recipe",
        title: "Weeknight dal",
        content: "Red lentil dal with cumin.",
        tags: ["cooking"],
        confidence: 0.9,
        fields: { ingredients: ["red lentils", "cumin"], servings: "4" },
      },
    ],
    relationships: [],
    entities: [],
    mentions: [],
  };
  db.prepare(
    "INSERT INTO extraction_jobs(id,source_agent,source_ref,input_text,status,result_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
  ).run(jobId, "manual", null, "text", "review", JSON.stringify(result), now, now);
  const candidate = { ...result.memories[0], sourceIndex: 0 };
  const bad = await app.inject({
    method: "POST",
    url: `/api/extract/${jobId}/approve`,
    payload: { candidates: [{ ...candidate, fields: { spiciness: "hot" } }] },
  });
  assert.equal(bad.statusCode, 400);
  const ok = await app.inject({
    method: "POST",
    url: `/api/extract/${jobId}/approve`,
    payload: { candidates: [{ ...candidate, fields: { ...candidate.fields, steps: "Rinse\nSimmer" } }] },
  });
  assert.equal(ok.statusCode, 200, ok.body);
  const saved = (await app.inject({ method: "GET", url: "/api/memories?q=Weeknight" })).json().memories[0];
  assert.deepEqual(saved.fields, { ingredients: ["red lentils", "cumin"], servings: "4", steps: ["Rinse", "Simmer"] });
});

test("merging fills missing fields from the duplicate", async () => {
  const primary = await create({
    type: "project",
    title: "Garden",
    content: "Raised beds.",
    fields: { goal: "Grow tomatoes" },
  });
  const duplicate = await create({
    type: "project",
    title: "Garden plan",
    content: "Raised beds by May.",
    fields: { goal: "Other goal", deadline: "2027-05" },
  });
  const merged = await app.inject({
    method: "POST",
    url: "/api/memories/merge",
    payload: { primaryId: primary, duplicateId: duplicate },
  });
  assert.equal(merged.statusCode, 200);
  assert.deepEqual((await getMemory(primary)).fields, { goal: "Grow tomatoes", deadline: "2027-05" });
});

// ---------- Topics ----------

test("k-means is deterministic and separates clear groups", () => {
  const v = (x: number, y: number) => {
    const n = Math.hypot(x, y);
    return { idx: null, val: Float32Array.from([x / n, y / n]) };
  };
  const points = [v(1, 0.05), v(1, 0.1), v(1, 0), v(0.05, 1), v(0.1, 1), v(0, 1)];
  const a = kmeans(points, 2, 2).assignment,
    b = kmeans(points, 2, 2).assignment;
  assert.deepEqual(a, b);
  assert.equal(new Set(a.slice(0, 3)).size, 1);
  assert.equal(new Set(a.slice(3)).size, 1);
  assert.notEqual(a[0], a[3]);
});

test("the number of topics is chosen from the data", () => {
  // Four tight groups of three points in 4 dimensions.
  const points: { idx: null; val: Float32Array }[] = [];
  for (let g = 0; g < 4; g++)
    for (let j = 0; j < 3; j++) {
      const val = new Float32Array(4).fill(0.05);
      val[g] = 1 + j * 0.05;
      const n = Math.hypot(...val);
      points.push({ idx: null, val: val.map((x) => x / n) });
    }
  assert.equal(chooseTopicCount(points, 4), 4);
});

const themes = {
  health: [
    ["Doctor appointment", "Annual checkup with the doctor about blood pressure and medication dosage."],
    ["Blood pressure log", "Morning blood pressure readings were lower after the new medication."],
    ["Medication refill", "Refill the blood pressure medication at the pharmacy before the doctor visit."],
    ["Doctor advice", "The doctor suggested walking daily to help blood pressure."],
  ],
  move: [
    ["Moving boxes", "Buy moving boxes and tape for packing the kitchen before the movers arrive."],
    ["Movers booked", "The movers arrive Saturday morning; packing boxes must be labelled by room."],
    ["New lease", "Signed the lease for the new apartment; movers need the building address."],
    ["Packing plan", "Pack books into small boxes first, then the kitchen, before the movers come."],
  ],
  dev: [
    ["SQLite schema", "Added a topics table to the SQLite schema for the graph clustering feature."],
    ["TypeScript build", "The TypeScript build compiles the server and the graph frontend separately."],
    ["Graph rendering", "React Flow renders the graph; clustering groups nodes into topic areas."],
    ["Clustering tests", "Wrote TypeScript tests for the clustering code and the SQLite topics table."],
  ],
};
const themeIds: Record<string, string[]> = {};
const topicOf = async () => {
  const graph = (await app.inject({ method: "GET", url: "/api/graph?limit=500" })).json();
  return new Map<string, string | null>(graph.nodes.map((n: any) => [n.id, n.topicId]));
};

test("rebuilding topics groups memories by theme", async () => {
  // Start from a clean slate: archive earlier test memories so only the themed ones are clustered.
  db.prepare("UPDATE memories SET status='archived'").run();
  for (const [theme, items] of Object.entries(themes)) {
    themeIds[theme] = [];
    for (const [title, content] of items)
      themeIds[theme].push(await create({ title, content, tags: theme === "health" ? ["health"] : [] }));
  }
  const r = await app.inject({ method: "POST", url: "/api/topics/rebuild", payload: {} });
  assert.equal(r.statusCode, 200, r.body);
  const body = r.json();
  assert.equal(body.method, "keywords");
  assert.equal(body.topicCount, 3, "picks three topics without being told");
  assert.equal(body.topics.length, 3);
  assert.equal(body.unassigned, 0);
  const topics = await topicOf();
  for (const ids of Object.values(themeIds)) assert.equal(new Set(ids.map((id) => topics.get(id))).size, 1);
  assert.equal(new Set(Object.values(themeIds).map((ids) => topics.get(ids[0]))).size, 3);
  // A tag shared by most memories names the topic; otherwise distinctive keywords do.
  const healthTopic = body.topics.find((t: any) => t.id === topics.get(themeIds.health[0]));
  assert.equal(healthTopic.name, "Health");
  const moveTopic = body.topics.find((t: any) => t.id === topics.get(themeIds.move[0]));
  assert.ok(
    moveTopic.keywords.some((k: string) => ["movers", "boxes", "packing"].includes(k)),
    moveTopic.keywords.join(),
  );
  assert.equal(healthTopic.memoryCount, 4);
});

test("renamed topics and moved memories survive a rebuild", async () => {
  const before = await topicOf();
  const moveTopicId = before.get(themeIds.move[0])!;
  const devTopicId = before.get(themeIds.dev[0])!;
  const renamed = await app.inject({
    method: "PATCH",
    url: `/api/topics/${moveTopicId}`,
    payload: { name: "House move" },
  });
  assert.equal(renamed.statusCode, 200);
  // Move one dev memory into the house move topic by hand.
  const moved = await app.inject({
    method: "PUT",
    url: `/api/memories/${themeIds.dev[3]}/topic`,
    payload: { topicId: moveTopicId },
  });
  assert.equal(moved.statusCode, 200);

  const rebuilt = await app.inject({ method: "POST", url: "/api/topics/rebuild", payload: {} });
  assert.equal(rebuilt.statusCode, 200);
  const after = await topicOf();
  assert.equal(after.get(themeIds.move[0]), moveTopicId, "topic id is reused");
  assert.equal(after.get(themeIds.dev[0]), devTopicId);
  assert.equal(after.get(themeIds.dev[3]), moveTopicId, "pinned assignment kept");
  const list = (await app.inject({ method: "GET", url: "/api/topics" })).json();
  const moveTopic = list.topics.find((t: any) => t.id === moveTopicId);
  assert.equal(moveTopic.name, "House move");
  assert.equal(moveTopic.nameLocked, true);
  assert.equal(moveTopic.pinnedCount, 1);
});

test("topics can be created, renamed with conflicts rejected, and deleted", async () => {
  const created = await app.inject({ method: "POST", url: "/api/topics", payload: { name: "Travel" } });
  assert.equal(created.statusCode, 201);
  const dupe = await app.inject({ method: "POST", url: "/api/topics", payload: { name: "travel" } });
  assert.equal(dupe.statusCode, 409);
  const topicId = created.json().topicId;
  const conflict = await app.inject({
    method: "PATCH",
    url: `/api/topics/${topicId}`,
    payload: { name: "House move" },
  });
  assert.equal(conflict.statusCode, 409);
  const badColor = await app.inject({ method: "PATCH", url: `/api/topics/${topicId}`, payload: { color: "red" } });
  assert.equal(badColor.statusCode, 400);

  await app.inject({ method: "PUT", url: `/api/memories/${themeIds.health[0]}/topic`, payload: { topicId } });
  assert.equal((await topicOf()).get(themeIds.health[0]), topicId);
  const unknown = await app.inject({
    method: "PUT",
    url: `/api/memories/${themeIds.health[0]}/topic`,
    payload: { topicId: "missing" },
  });
  assert.equal(unknown.statusCode, 404);

  const removed = await app.inject({ method: "DELETE", url: `/api/topics/${topicId}` });
  assert.equal(removed.statusCode, 200);
  assert.equal((await topicOf()).get(themeIds.health[0]), null);
  assert.equal((await app.inject({ method: "GET", url: "/api/topics" })).json().unassigned, 1);
});

test("rebuild validates the requested topic count", async () => {
  const r = await app.inject({ method: "POST", url: "/api/topics/rebuild", payload: { count: 1 } });
  assert.equal(r.statusCode, 400);
});

test("topic routes are owner-only", async () => {
  delete process.env.ENABLE_LOCAL_WORKSPACE_ROUTES;
  try {
    const blocked = await app.inject({ method: "GET", url: "/api/topics" });
    assert.equal(blocked.statusCode, 404);
  } finally {
    process.env.ENABLE_LOCAL_WORKSPACE_ROUTES = "true";
  }
});
