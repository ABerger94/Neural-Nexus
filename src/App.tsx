import { useEffect, useState } from "react";

type Memory = { id: string; title: string; content: string; tags: string[]; source: string; updatedAt: string };
const API = "http://127.0.0.1:4317";

export default function App() {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("Connecting to local knowledge store");
  const [selected, setSelected] = useState<Memory | null>(null);

  async function load(q = "") {
    try {
      const response = await fetch(`${API}/api/memories?q=${encodeURIComponent(q)}`);
      if (!response.ok) throw new Error("API unavailable");
      const data = await response.json();
      setMemories(data.memories ?? []);
      setStatus("Local database connected");
    } catch {
      setStatus("API not connected — start the backend with npm run dev");
    }
  }

  useEffect(() => { void load(); }, []);

  return (
    <main className="shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">N</span><div><b>NEURAL NEXUS</b><small>PERSONAL KNOWLEDGE SYSTEM</small></div></div>
        <div className="nav-label">WORKSPACE</div>
        <button className="nav-item active">◈ <span>Knowledge</span></button>
        <button className="nav-item" onClick={() => setStatus("Agent API is available at /api/v1")}>⌘ <span>Connected agents</span></button>
        <div className="sidebar-bottom"><span className="pulse" /> Local-first workspace</div>
      </aside>
      <section className="main">
        <header className="topbar"><div><span className="eyebrow">YOUR SECOND BRAIN</span><h1>Knowledge</h1></div><div className="connection"><i /> {status}</div></header>
        <section className="hero"><div><span className="eyebrow">NEURAL NEXUS / MEMORY</span><h2>Your knowledge,<br/><em>connected.</em></h2><p>A shared memory layer for your ideas, projects, and AI agents.</p></div><div className="hero-orbit"><div className="orbit o1"/><div className="orbit o2"/><div className="core">N</div><span className="node n1"/><span className="node n2"/><span className="node n3"/></div></section>
        <div className="section-head"><div><span className="eyebrow">MEMORY INDEX</span><h2>Knowledge base <small>{memories.length}</small></h2></div><div className="search"><span>⌕</span><input value={query} onChange={e => {setQuery(e.target.value); void load(e.target.value);}} placeholder="Search your memories..." /></div></div>
        <div className="memory-grid">
          {memories.map(memory => <button className="memory-card" key={memory.id} onClick={() => setSelected(memory)}><span className="card-type">MEMORY / {memory.source.toUpperCase()}</span><h3>{memory.title}</h3><p>{memory.content}</p><div className="tags">{memory.tags.map(tag => <span key={tag}>{tag}</span>)}</div></button>)}
          {memories.length === 0 && <div className="empty"><div className="empty-icon">✳</div><h3>Your knowledge graph starts here.</h3><p>Capture an idea manually or connect an AI agent to begin building shared memory.</p><button onClick={() => setStatus("Use POST /api/v1/memories to send your first memory.")}>Explore agent API</button></div>}
        </div>
      </section>
      {selected && <div className="overlay" onClick={() => setSelected(null)}><article className="detail" onClick={e => e.stopPropagation()}><button className="close" onClick={() => setSelected(null)}>×</button><span className="eyebrow">MEMORY DETAIL</span><h2>{selected.title}</h2><p>{selected.content}</p><div className="tags">{selected.tags.map(t => <span key={t}>{t}</span>)}</div><small>Source: {selected.source}</small></article></div>}
    </main>
  );
}
