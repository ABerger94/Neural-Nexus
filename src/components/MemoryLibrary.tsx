import { useMemo, useState } from "react";
import type { Memory } from "../types";
type View = "grid" | "list";
export default function MemoryLibrary({
  memories,
  query,
  onQuery,
  onSelect,
  loading,
}: {
  memories: Memory[];
  query: string;
  onQuery: (q: string) => void;
  onSelect: (m: Memory) => void;
  loading: boolean;
}) {
  const [view, setView] = useState<View>("list");
  const [type, setType] = useState("all");
  const [agent, setAgent] = useState("all");
  const [status, setStatus] = useState("active");
  const [sort, setSort] = useState("updated");
  const types = useMemo(() => [...new Set(memories.map((m) => m.type).filter(Boolean))].sort(), [memories]);
  const agents = useMemo(() => [...new Set(memories.map((m) => m.agentId).filter(Boolean))].sort(), [memories]);
  const visible = useMemo(
    () =>
      memories
        .filter(
          (m) =>
            (type === "all" || m.type === type) &&
            (agent === "all" || m.agentId === agent) &&
            (status === "all" || m.status === status),
        )
        .sort((a, b) =>
          sort === "title"
            ? a.title.localeCompare(b.title)
            : sort === "confidence"
              ? (b.confidence ?? 0) - (a.confidence ?? 0)
              : Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
        ),
    [memories, type, agent, status, sort],
  );
  return (
    <section className="page-stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">MEMORY INDEX</span>
          <h2>Everything worth remembering</h2>
          <p>Search, organize, and refine your accumulated knowledge.</p>
        </div>
        <div className="heading-meta">
          <b>{visible.length.toLocaleString()}</b>
          <span>memories shown</span>
        </div>
      </div>
      <div className="library-toolbar">
        <label className="search-field">
          <span>⌕</span>
          <input value={query} onChange={(e) => onQuery(e.target.value)} placeholder="Search titles, content, tags…" />
          <kbd> / </kbd>
        </label>
        <div className="toolbar-actions">
          <div className="view-toggle">
            <button className={view === "list" ? "selected" : ""} onClick={() => setView("list")} title="List view">
              ☷
            </button>
            <button className={view === "grid" ? "selected" : ""} onClick={() => setView("grid")} title="Grid view">
              ▦
            </button>
          </div>
        </div>
      </div>
      <div className="filter-row">
        <label>
          TYPE{" "}
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="all">All types</option>
            {types.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          AGENT{" "}
          <select value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="all">All agents</option>
            {agents.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label>
          STATUS{" "}
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="active">Active</option>
            <option value="all">All statuses</option>
            <option value="archived">Archived</option>
          </select>
        </label>
        <label className="sort-control">
          SORT{" "}
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="updated">Recently updated</option>
            <option value="title">Title A–Z</option>
            <option value="confidence">Confidence</option>
          </select>
        </label>
      </div>
      {loading && memories.length === 0 ? (
        <div className={view === "list" ? "memory-list" : "memory-grid"}>
          {Array.from({ length: 6 }, (_, i) => (
            <div className="skeleton-memory" key={i}>
              <i />
              <b />
              <span />
              <span />
            </div>
          ))}
        </div>
      ) : visible.length ? (
        <div className={view === "list" ? "memory-list" : "memory-grid"}>
          {visible.map((m) => (
            <button
              key={m.id}
              className={`memory-item ${view === "grid" ? "memory-tile" : ""}`}
              onClick={() => onSelect(m)}
            >
              <span className="memory-type-dot" data-type={m.type} />
              <div className="memory-main">
                <div className="memory-title-row">
                  <b>{m.title}</b>
                  <span className="memory-type">{m.type}</span>
                </div>
                <p>{m.content}</p>
                <div className="memory-meta">
                  {m.tags.slice(0, 4).map((t) => (
                    <span className="tag" key={t}>
                      {t}
                    </span>
                  ))}
                  <span className="memory-agent">{m.agentId || "local"}</span>
                </div>
              </div>
              <time>
                {m.updatedAt
                  ? new Date(m.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })
                  : "—"}
              </time>
              <span className="row-chevron">›</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <div className="empty-symbol">◈</div>
          <h3>{query ? "No matching memories" : "Your knowledge library is ready"}</h3>
          <p>
            {query
              ? "Try another search or relax the filters."
              : "Capture a decision, preference, useful fact, or project detail to start building your second brain."}
          </p>
        </div>
      )}
    </section>
  );
}
