import type { ReactNode } from "react";
type Tab = "Overview" | "Memories" | "Add knowledge" | "Knowledge Graph" | "Ask Nexus" | "Agents";
const items: { tab: Tab; glyph: string; label: string }[] = [
  { tab: "Overview", glyph: "⌂", label: "Overview" },
  { tab: "Memories", glyph: "◈", label: "Memory library" },
  { tab: "Add knowledge", glyph: "+", label: "Add knowledge" },
  { tab: "Knowledge Graph", glyph: "⌘", label: "Knowledge graph" },
  { tab: "Ask Nexus", glyph: "◎", label: "Ask Nexus" },
  { tab: "Agents", glyph: "⇄", label: "Agents" },
];
export default function Sidebar({
  tab,
  onNavigate,
  collapsed,
  onToggle,
  connected,
}: {
  tab: Tab;
  onNavigate: (tab: Tab) => void;
  collapsed: boolean;
  onToggle: () => void;
  connected: boolean;
}) {
  return (
    <aside className={`sidebar ${collapsed ? "sidebar-collapsed" : ""}`}>
      <div className="brand-row">
        <div className="brand-mark">N</div>
        {!collapsed && (
          <div className="brand-copy">
            <b>NEURAL NEXUS</b>
            <small>COGNITIVE WORKSPACE</small>
          </div>
        )}
        <button
          className="icon-button sidebar-toggle"
          onClick={onToggle}
          title={collapsed ? "Expand navigation" : "Collapse navigation"}
          aria-label="Toggle navigation"
        >
          {collapsed ? "»" : "«"}
        </button>
      </div>
      <div className="nav-caption">{!collapsed && "WORKSPACE"}</div>
      <nav className="primary-nav">
        {items.map((item) => (
          <button
            key={item.tab}
            className={`nav-item ${tab === item.tab ? "active" : ""}`}
            onClick={() => onNavigate(item.tab)}
            title={collapsed ? item.label : undefined}
          >
            <span className="nav-glyph">{item.glyph}</span>
            {!collapsed && <span>{item.label}</span>}
            {item.tab === "Add knowledge" && !collapsed && <span className="nav-shortcut">+</span>}
          </button>
        ))}
      </nav>
      <div className="sidebar-bottom">
        <div className={`connection-pill ${connected ? "online" : "offline"}`}>
          <i />
          {!collapsed && (connected ? "Workspace connected" : "Backend unavailable")}
        </div>
        {!collapsed && <div className="sidebar-footnote">Your knowledge, connected.</div>}
      </div>
    </aside>
  );
}
