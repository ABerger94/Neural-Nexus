import { useEffect, useState } from "react";
import type { Graph, Memory, MemoryFields, MemoryTemplate, Topic } from "../types";
import { typeColor } from "../types";
import {
  TemplateFieldsEditor,
  TemplateFieldsView,
  TypeSelect,
  compactFields,
  fitFields,
  templateFor,
} from "./TemplateFields";
export type MemoryEdit = { title: string; content: string; type: string; fields: MemoryFields };
export default function MemoryDrawer({
  memory,
  memories,
  graph,
  onClose,
  onSave,
  onDelete,
  onConnect,
  onReviewAmendment,
  onRevert,
  onMerge,
  onShare,
  onRestore,
  templates,
  topics,
  onMoveTopic,
}: {
  templates: MemoryTemplate[];
  topics: Topic[];
  onMoveTopic: (memoryId: string, topicId: string | null) => Promise<void>;
  memory: Memory | null;
  memories: Memory[];
  graph: Graph;
  onClose: () => void;
  onSave: (id: string, edit: MemoryEdit) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onConnect: (sourceId: string, targetId: string, label: string) => Promise<void>;
  onReviewAmendment: (id: string, status: "approved" | "rejected") => Promise<void>;
  onRevert: (memoryId: string, versionId: string) => Promise<void>;
  onMerge: (primaryId: string, duplicateId: string) => Promise<void>;
  onShare: (memoryId: string, shared: boolean) => Promise<void>;
  onRestore: (memoryId: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false),
    [title, setTitle] = useState(""),
    [content, setContent] = useState(""),
    [type, setType] = useState("memory"),
    [fields, setFields] = useState<MemoryFields>({});
  const [search, setSearch] = useState(""),
    [target, setTarget] = useState<Memory | null>(null),
    [label, setLabel] = useState("related to"),
    [saving, setSaving] = useState(false);
  const [versions, setVersions] = useState<any[]>([]),
    [amendments, setAmendments] = useState<any[]>([]),
    [sources, setSources] = useState<any[]>([]),
    [conflicts, setConflicts] = useState<any[]>([]),
    [mergeTarget, setMergeTarget] = useState(""),
    [sharing, setSharing] = useState(false);
  const loadGovernance = async (id: string) => {
    const [v, a, s, x] = await Promise.all([
      fetch(`/api/memories/${id}/versions`),
      fetch("/api/amendments"),
      fetch(`/api/memories/${id}/sources`),
      fetch(`/api/memories/${id}/conflicts`),
    ]);
    if (v.ok) setVersions((await v.json()).versions ?? []);
    if (a.ok) setAmendments(((await a.json()).amendments ?? []).filter((x: any) => x.memory_id === id));
    if (s.ok) setSources((await s.json()).sources ?? []);
    if (x.ok) setConflicts((await x.json()).conflicts ?? []);
  };
  useEffect(() => {
    if (memory) void loadGovernance(memory.id);
    else {
      setVersions([]);
      setAmendments([]);
      setSources([]);
      setConflicts([]);
    }
  }, [memory?.id]);
  useEffect(() => {
    setEditing(false);
    setTitle(memory?.title ?? "");
    setContent(memory?.content ?? "");
    setType(memory?.type ?? "memory");
    setFields(memory?.fields ?? {});
    setSearch("");
    setTarget(null);
    setLabel("related to");
  }, [memory?.id]);
  useEffect(() => {
    if (!memory) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [memory, onClose]);
  if (!memory) return null;
  const editTemplate = templateFor(templates, type),
    viewTemplate = templateFor(templates, memory.type);
  const existing = new Set(
    graph.edges.flatMap((e) => [[e.source, e.target].join(":"), [e.target, e.source].join(":")]),
  );
  const matches = memories
    .filter(
      (m) =>
        m.id !== memory.id &&
        !existing.has([memory.id, m.id].join(":")) &&
        m.title.toLowerCase().includes(search.toLowerCase()),
    )
    .slice(0, 6);
  return (
    <div className="drawer-layer" onMouseDown={onClose}>
      <aside
        className="memory-drawer"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Memory details"
      >
        <header className="drawer-header">
          <div>
            <span className="eyebrow">MEMORY DETAIL</span>
            <p>{memory.source || "Unknown source"}</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Close details">
            ×
          </button>
        </header>
        {editing ? (
          <div className="drawer-content">
            <label className="form-field">
              TITLE
              <input value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="form-field">
              CONTENT
              <textarea rows={8} value={content} onChange={(e) => setContent(e.target.value)} />
            </label>
            <TypeSelect
              templates={templates}
              value={type}
              onChange={(next) => {
                setType(next);
                setFields((current) => fitFields(templates, next, current));
              }}
            />
            {editTemplate && <TemplateFieldsEditor template={editTemplate} value={fields} onChange={setFields} />}
            <div className="drawer-actions">
              <button
                className="button-primary"
                disabled={saving || !title.trim() || !content.trim()}
                onClick={async () => {
                  setSaving(true);
                  try {
                    await onSave(memory.id, { title, content, type, fields: compactFields(fields) });
                    setEditing(false);
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                {saving ? "Saving…" : "Save changes"}
              </button>
              <button className="button-quiet" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="drawer-content">
            <div className="drawer-type" style={{ color: typeColor(memory.type) }}>
              {memory.type.toUpperCase()} <span>·</span> {memory.status}
            </div>
            <h2>{memory.title}</h2>
            <p className="drawer-body">{memory.content}</p>
            {viewTemplate && <TemplateFieldsView template={viewTemplate} value={memory.fields} />}
            <div className="tag-row">
              {memory.tags.map((t) => (
                <span className="tag" key={t}>
                  {t}
                </span>
              ))}
            </div>
            <div className="detail-facts">
              <div>
                <small>AGENT</small>
                <b>{memory.agentId || "local"}</b>
              </div>
              <div>
                <small>CONFIDENCE</small>
                <b>{memory.confidence == null ? "Not scored" : `${Math.round(memory.confidence * 100)}%`}</b>
              </div>
              <div>
                <small>UPDATED</small>
                <b>{memory.updatedAt ? new Date(memory.updatedAt).toLocaleString() : "Unknown"}</b>
              </div>
            </div>
            {memory.status === "active" && (
              <div className="drawer-topic">
                <label className="form-field">
                  TOPIC
                  <select
                    value={memory.topicId ?? ""}
                    disabled={!topics.length}
                    onChange={(e) => void onMoveTopic(memory.id, e.target.value || null)}
                  >
                    <option value="">
                      {topics.length ? "No topic" : "No topics yet: build them in Knowledge Graph"}
                    </option>
                    {topics.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                {memory.topicPinned && <small>You placed this memory here, so rebuilding topics won't move it.</small>}
              </div>
            )}
            <section className="connect-section">
              <span className="eyebrow">EXPLORE CONNECTIONS</span>
              <div className="connect-search">
                <input
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setTarget(null);
                  }}
                  placeholder="Find another memory…"
                />
                {matches.length > 0 && search && !target && (
                  <div className="connect-menu">
                    {matches.map((m) => (
                      <button key={m.id} onClick={() => setTarget(m)}>
                        {m.title}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {target && (
                <div className="connect-confirm">
                  <p>
                    Connect to <b>{target.title}</b>
                  </p>
                  <input value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Relationship label" />
                  <button
                    className="button-primary"
                    onClick={async () => {
                      await onConnect(memory.id, target.id, label);
                      setTarget(null);
                      setSearch("");
                    }}
                  >
                    Create connection
                  </button>
                </div>
              )}
            </section>
            {memory.status !== "archived" && (
              <div className="drawer-actions">
                <button
                  className="button-secondary"
                  disabled={sharing}
                  onClick={async () => {
                    setSharing(true);
                    try {
                      await onShare(memory.id, memory.metadata?.shared !== true);
                    } finally {
                      setSharing(false);
                    }
                  }}
                >
                  {sharing
                    ? "Updating…"
                    : memory.metadata?.shared === true
                      ? "Shared with agents · Make private"
                      : "Share with connected agents"}
                </button>
              </div>
            )}
            <section className="connect-section governance-section">
              <span className="eyebrow">MEMORY GOVERNANCE</span>
              <div className="detail-facts">
                <div>
                  <small>VERSION HISTORY</small>
                  <b>{versions.length} saved versions</b>
                </div>
                <div>
                  <small>PENDING AMENDMENTS</small>
                  <b>{amendments.length}</b>
                </div>
                <div>
                  <small>SOURCE RECORDS</small>
                  <b>{sources.length}</b>
                </div>
              </div>
              {conflicts.length > 0 && (
                <div className="caveat">
                  <b>{conflicts.length} unresolved amendment conflict(s).</b> Competing agent proposals overlap. Review
                  the proposed changes and resolve them before approving a stale amendment.
                </div>
              )}
              {amendments.length > 0 && (
                <div className="governance-list">
                  <b>Proposed corrections</b>
                  {amendments.map((a) => (
                    <article className="candidate-row" key={a.id}>
                      <div>
                        <b>
                          {a.proposed_by} · {a.actor_type}
                        </b>
                        <p>
                          {Object.entries(a.proposal ?? {})
                            .map(([k, v]) => `${k}: ${String(v)}`)
                            .join(" · ")}
                        </p>
                        {a.change_note && <small>{a.change_note}</small>}
                      </div>
                      <div className="suggestion-actions">
                        <button
                          className="button-secondary"
                          onClick={() => void onReviewAmendment(a.id, "rejected").then(() => loadGovernance(memory.id))}
                        >
                          Reject
                        </button>
                        <button
                          className="button-primary"
                          onClick={() => void onReviewAmendment(a.id, "approved").then(() => loadGovernance(memory.id))}
                        >
                          Approve
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
              <div className="governance-list">
                <b>Previous versions</b>
                {versions.length ? (
                  versions.map((v) => (
                    <article className="candidate-row" key={v.id}>
                      <div>
                        <b>
                          Version {v.version} · {v.changeType}
                        </b>
                        <small>
                          {v.changedBy} ({v.actorType}) · {new Date(v.createdAt).toLocaleString()}
                        </small>
                        {v.changeNote && <small>{v.changeNote}</small>}
                        {Object.entries(v.changes ?? {}).map(([field, change]: [string, any]) => (
                          <small key={field}>
                            {field}: {String(change.from)} → {String(change.to)}
                          </small>
                        ))}
                      </div>
                      <button
                        className="button-secondary"
                        onClick={() => {
                          if (
                            window.confirm(
                              `Restore version ${v.version}? The current version will be preserved in history.`,
                            )
                          )
                            void onRevert(memory.id, v.id).then(() => loadGovernance(memory.id));
                        }}
                      >
                        Restore
                      </button>
                    </article>
                  ))
                ) : (
                  <p className="empty-copy">No prior edits recorded yet.</p>
                )}
              </div>
              <div className="governance-list">
                <b>Source attribution</b>
                {sources.map((s) => (
                  <article className="candidate-row" key={s.id}>
                    <div>
                      <b>{s.sourceLabel}</b>
                      <small>
                        Original agent: {s.sourceAgent} · Added by {s.addedBy}
                      </small>
                    </div>
                  </article>
                ))}
              </div>
              <div className="connect-confirm">
                <b>Merge duplicate into this memory</b>
                <select value={mergeTarget} onChange={(e) => setMergeTarget(e.target.value)}>
                  <option value="">Choose a duplicate memory…</option>
                  {memories
                    .filter((m) => m.id !== memory.id && m.status !== "archived")
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.title}
                      </option>
                    ))}
                </select>
                <button
                  className="button-secondary"
                  disabled={!mergeTarget}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Merge this memory into the current record? The duplicate will be archived and its source retained.",
                      )
                    )
                      void onMerge(memory.id, mergeTarget).then(() => {
                        setMergeTarget("");
                        void loadGovernance(memory.id);
                      });
                  }}
                >
                  Merge selected memory
                </button>
              </div>
            </section>
            <div className="drawer-actions">
              {memory.status === "archived" ? (
                <button className="button-primary" onClick={() => void onRestore(memory.id)}>
                  Restore memory
                </button>
              ) : (
                <>
                  <button className="button-primary" onClick={() => setEditing(true)}>
                    Edit memory
                  </button>
                  <button className="button-danger" onClick={() => void onDelete(memory.id)}>
                    Archive
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
