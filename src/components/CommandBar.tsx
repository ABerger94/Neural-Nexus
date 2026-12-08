import { useEffect, useRef } from "react";
import type { Memory } from "../types";
type Tab = "Overview" | "Memories" | "Add knowledge" | "Knowledge Graph" | "Ask Nexus" | "Agents";
const commands: { tab: Tab; title: string; detail: string; glyph: string }[] = [
  { tab: "Overview", title: "Open overview", detail: "Workspace summary", glyph: "⌂" },
  { tab: "Memories", title: "Browse memories", detail: "Search and manage knowledge", glyph: "◈" },
  { tab: "Add knowledge", title: "Capture knowledge", detail: "Save a fact or extract a conversation", glyph: "+" },
  { tab: "Knowledge Graph", title: "Explore knowledge graph", detail: "Discover connected memories", glyph: "⌘" },
  { tab: "Ask Nexus", title: "Ask Nexus", detail: "Reason over stored knowledge", glyph: "◎" },
  { tab: "Agents", title: "Manage agents", detail: "Review connected agent activity", glyph: "⇄" },
];
export default function CommandBar({
  open,
  value,
  onChange,
  memories,
  onNavigate,
  onSelectMemory,
  onClose,
}: {
  open: boolean;
  value: string;
  onChange: (value: string) => void;
  memories: Memory[];
  onNavigate: (tab: Tab) => void;
  onSelectMemory: (memory: Memory) => void;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  if (!open) return null;
  const q = value.trim().toLowerCase();
  const matchedCommands = commands.filter((c) => !q || `${c.title} ${c.detail}`.toLowerCase().includes(q));
  const matchedMemories = q
    ? memories.filter((m) => `${m.title} ${m.content} ${m.tags.join(" ")}`.toLowerCase().includes(q)).slice(0, 5)
    : [];
  return (
    <div className="command-backdrop" onMouseDown={onClose}>
      <section
        className="command-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Command search"
      >
        <div className="command-input-wrap">
          <span>⌕</span>
          <input
            ref={input}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="Search memories or jump anywhere…"
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "Enter" && matchedMemories[0]) {
                onSelectMemory(matchedMemories[0]);
                onClose();
              }
            }}
          />
          <kbd>ESC</kbd>
        </div>
        {matchedMemories.length > 0 && (
          <div className="command-section">
            <small>MEMORIES</small>
            {matchedMemories.map((m) => (
              <button
                key={m.id}
                className="command-result"
                onClick={() => {
                  onSelectMemory(m);
                  onClose();
                }}
              >
                <span className="command-glyph">◈</span>
                <span>
                  <b>{m.title}</b>
                  <small>
                    {m.type} · {m.content.slice(0, 90)}
                  </small>
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="command-section">
          <small>{q ? "NAVIGATION" : "QUICK ACTIONS"}</small>
          {matchedCommands.map((c) => (
            <button
              key={c.tab}
              className="command-result"
              onClick={() => {
                onNavigate(c.tab);
                onClose();
              }}
            >
              <span className="command-glyph">{c.glyph}</span>
              <span>
                <b>{c.title}</b>
                <small>{c.detail}</small>
              </span>
              <kbd>↵</kbd>
            </button>
          ))}
        </div>
        <footer>
          <span>↑↓ Navigate</span>
          <span>Enter to open</span>
          <span>Esc to close</span>
        </footer>
      </section>
    </div>
  );
}
