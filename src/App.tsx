import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  MarkerType,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import Sidebar from "./components/Sidebar";
import CommandBar from "./components/CommandBar";
import MemoryLibrary from "./components/MemoryLibrary";
import MemoryDrawer, { type MemoryEdit } from "./components/MemoryDrawer";
import { TemplateFieldsEditor, TypeSelect, compactFields, fitFields, templateFor } from "./components/TemplateFields";
import Toast from "./components/Toast";
import { typeColor } from "./types";
import type { Graph, Memory, MemoryFields, MemoryTemplate, Stats, Topic } from "./types";

type Tab = "Overview" | "Memories" | "Add knowledge" | "Knowledge Graph" | "Ask Nexus" | "Agents";
type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: { id: string; title: string }[];
  caveats?: string[];
};
const API = "";
const makeId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// Topic map layout: each topic is a rounded area holding its memories in a small grid.
const CARD_W = 230,
  CELL_W = 262,
  CELL_H = 132,
  AREA_PAD = 26,
  AREA_HEADER = 62,
  AREA_GAP = 90,
  TARGET_ASPECT = 1.9; // roughly the graph canvas's width / height
const UNASSIGNED = "unassigned";
const areaId = (topicId: string) => `topic-area:${topicId}`;
type AreaData = { name: string; color: string; count: number; keywords: string[] };
function TopicAreaNode({ data }: NodeProps) {
  const d = data as unknown as AreaData;
  return (
    <div className="topic-area-label" style={{ color: d.color }}>
      <b>{d.name}</b>
      <span>{d.count}</span>
      {d.keywords.length > 0 && <small>{d.keywords.slice(0, 4).join(" · ")}</small>}
    </div>
  );
}
const nodeTypes = { topicArea: TopicAreaNode };

export default function App() {
  const [tab, setTab] = useState<Tab>("Overview");
  const [memories, setMemories] = useState<Memory[]>([]);
  const [query, setQuery] = useState("");
  const [graph, setGraph] = useState<Graph>({ nodes: [], edges: [] });
  const [stats, setStats] = useState<Stats>({});
  const [health, setHealth] = useState<any>(null);
  const [duplicatePairs, setDuplicatePairs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<Memory | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [captureMode, setCaptureMode] = useState<"manual" | "extract">("manual");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [tags, setTags] = useState("");
  const [extractText, setExtractText] = useState("");
  const [extraction, setExtraction] = useState<any>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [contextOpen, setContextOpen] = useState(true);
  const [graphQuery, setGraphQuery] = useState("");
  const [graphType, setGraphType] = useState("all");
  const [focusId, setFocusId] = useState<string | null>(null);
  const [templates, setTemplates] = useState<MemoryTemplate[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [unassignedCount, setUnassignedCount] = useState(0);
  const [groupBy, setGroupBy] = useState<"topic" | "type">("topic");
  const [focusTopic, setFocusTopic] = useState<string | null>(null);
  const [topicBusy, setTopicBusy] = useState(false);
  const [renamingTopic, setRenamingTopic] = useState<{ id: string; name: string } | null>(null);
  const [newTopicName, setNewTopicName] = useState("");
  const [captureType, setCaptureType] = useState("memory");
  const [captureFields, setCaptureFields] = useState<MemoryFields>({});
  const [relationshipReview, setRelationshipReview] = useState<{
    edgeId: string;
    source: Memory | null;
    target: Memory | null;
    loading: boolean;
  } | null>(null);

  const loadMemories = useCallback(async (q = "", signal?: AbortSignal) => {
    const response = await fetch(`${API}/api/memories?q=${encodeURIComponent(q)}`, { signal });
    if (!response.ok) throw new Error("Unable to load memories");
    const data = await response.json();
    setMemories(data.memories ?? []);
  }, []);
  const refresh = useCallback(async () => {
    try {
      const [memoryResponse, graphResponse, statsResponse, healthResponse, duplicatesResponse, topicsResponse] =
        await Promise.all([
          fetch(`${API}/api/memories?q=${encodeURIComponent(query)}`),
          fetch("/api/graph?limit=350"),
          fetch("/api/stats"),
          fetch("/api/diagnostics"),
          fetch("/api/duplicates?limit=8"),
          fetch("/api/topics"),
        ]);
      if (
        !memoryResponse.ok ||
        !graphResponse.ok ||
        !statsResponse.ok ||
        !healthResponse.ok ||
        !duplicatesResponse.ok ||
        !topicsResponse.ok
      )
        throw new Error("Workspace API unavailable");
      const [m, g, s, h, d, t] = await Promise.all([
        memoryResponse.json(),
        graphResponse.json(),
        statsResponse.json(),
        healthResponse.json(),
        duplicatesResponse.json(),
        topicsResponse.json(),
      ]);
      setTopics(t.topics ?? []);
      setUnassignedCount(t.unassigned ?? 0);
      setMemories(m.memories ?? []);
      setGraph(g);
      setStats(s);
      setHealth(h);
      setDuplicatePairs(d.pairs ?? []);
      setConnected(true);
    } catch {
      setConnected(false);
      setNotice("Backend unavailable — start the API with npm run dev");
    } finally {
      setLoading(false);
    }
  }, [query]);
  useEffect(() => {
    void refresh();
    fetch("/api/templates")
      .then((r) => (r.ok ? r.json() : { templates: [] }))
      .then((data) => setTemplates(data.templates ?? []))
      .catch(() => setTemplates([]));
  }, []);
  // Keep the open drawer in sync with reloaded memories (fields, topic, edits).
  useEffect(() => {
    setSelected((current) => (current ? (memories.find((m) => m.id === current.id) ?? current) : current));
  }, [memories]);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadMemories(query, controller.signal).catch((error) => {
        if (error?.name !== "AbortError") setConnected(false);
      });
    }, 280);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, loadMemories]);
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((v) => !v);
      }
      if (event.key === "Escape") {
        setCommandOpen(false);
      }
      if (event.key === "/" && !["INPUT", "TEXTAREA"].includes((event.target as HTMLElement)?.tagName ?? "")) {
        event.preventDefault();
        setCommandOpen(true);
      }
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);

  const recent = useMemo(
    () => [...memories].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 6),
    [memories],
  );
  const pendingEdges = useMemo(() => graph.edges.filter((e) => e.status === "suggested"), [graph.edges]);
  const graphTypes = useMemo(() => [...new Set(graph.nodes.map((n) => n.type).filter(Boolean))].sort(), [graph.nodes]);
  const visibleGraphNodes = useMemo(() => {
    const q = graphQuery.trim().toLowerCase();
    return graph.nodes.filter(
      (n) => (graphType === "all" || n.type === graphType) && (!q || n.title.toLowerCase().includes(q)),
    );
  }, [graph.nodes, graphQuery, graphType]);
  const graphNodeIds = useMemo(() => new Set(visibleGraphNodes.map((n) => n.id)), [visibleGraphNodes]);
  // Use separated type lanes with a fixed grid. The previous circular layout capped
  // each cluster radius, so larger clusters collapsed into overlapping rings.
  const graphPositions = useMemo(() => {
    const groups = new Map<string, typeof visibleGraphNodes>();
    for (const node of visibleGraphNodes) {
      const key = node.type || "memory";
      groups.set(key, [...(groups.get(key) ?? []), node]);
    }
    const entries = [...groups.entries()];
    const positions = new Map<string, { x: number; y: number }>();
    let laneX = 120;
    for (const [, items] of entries) {
      const columns = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(items.length))));
      items.forEach((node, index) => {
        const column = index % columns;
        const row = Math.floor(index / columns);
        positions.set(node.id, { x: laneX + column * 300, y: 120 + row * 155 });
      });
      laneX += columns * 300 + 260;
    }
    return positions;
  }, [visibleGraphNodes]);
  // Keep the selected memory and every directly connected memory visually prominent.
  // Relationships are treated as undirected for exploration, regardless of edge direction.
  const connectedNodeIds = useMemo(() => {
    if (!focusId) return new Set<string>();
    const ids = new Set<string>([focusId]);
    for (const edge of graph.edges) {
      if (edge.source === focusId) ids.add(edge.target);
      if (edge.target === focusId) ids.add(edge.source);
    }
    return ids;
  }, [graph.edges, focusId]);
  const connectedEdgeIds = useMemo(
    () =>
      new Set(focusId ? graph.edges.filter((e) => e.source === focusId || e.target === focusId).map((e) => e.id) : []),
    [graph.edges, focusId],
  );
  const topicById = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);
  const byTopic = groupBy === "topic" && topics.length > 0;
  // Topic areas: one rounded region per topic, packed left to right into rows. Memory
  // positions are relative to their area, so React Flow draws them inside it.
  const topicLayout = useMemo(() => {
    if (!byTopic) return null;
    const groups = new Map<string, typeof visibleGraphNodes>();
    for (const node of visibleGraphNodes) {
      const key = node.topicId && topicById.has(node.topicId) ? node.topicId : UNASSIGNED;
      groups.set(key, [...(groups.get(key) ?? []), node]);
    }
    const order = [
      ...topics.map((t) => t.id).filter((id) => groups.has(id)),
      ...(groups.has(UNASSIGNED) ? [UNASSIGNED] : []),
    ];
    const areas: { id: string; x: number; y: number; width: number; height: number; count: number }[] = [];
    const children = new Map<string, { parent: string; x: number; y: number }>();
    const sizes = order.map((id) => {
      const count = groups.get(id)!.length;
      const columns = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(count))));
      return {
        columns,
        width: AREA_PAD * 2 + (columns - 1) * CELL_W + CARD_W,
        height: AREA_HEADER + AREA_PAD + Math.ceil(count / columns) * CELL_H,
      };
    });
    // Wrap rows so the whole map comes out about as wide as the canvas is, relative to its height.
    const totalArea = sizes.reduce((n, a) => n + (a.width + AREA_GAP) * (a.height + AREA_GAP), 0);
    const rowWidth = Math.max(...sizes.map((a) => a.width), Math.sqrt(totalArea * TARGET_ASPECT));
    let x = 0,
      y = 0,
      rowHeight = 0;
    for (const [index, id] of order.entries()) {
      const items = groups.get(id)!;
      const { columns, width, height } = sizes[index];
      if (x > 0 && x + width > rowWidth) {
        x = 0;
        y += rowHeight + AREA_GAP;
        rowHeight = 0;
      }
      areas.push({ id, x, y, width, height, count: items.length });
      items.forEach((node, index) =>
        children.set(node.id, {
          parent: areaId(id),
          x: AREA_PAD + (index % columns) * CELL_W,
          y: AREA_HEADER + Math.floor(index / columns) * CELL_H,
        }),
      );
      x += width + AREA_GAP;
      rowHeight = Math.max(rowHeight, height);
    }
    return { areas, children };
  }, [byTopic, visibleGraphNodes, topics, topicById]);
  const topicMemberIds = useMemo(
    () =>
      new Set(
        focusTopic
          ? visibleGraphNodes
              .filter((n) =>
                focusTopic === UNASSIGNED ? !n.topicId || !topicById.has(n.topicId) : n.topicId === focusTopic,
              )
              .map((n) => n.id)
          : [],
      ),
    [focusTopic, visibleGraphNodes, topicById],
  );
  const nodes = useMemo<Node[]>(
    () => [
      ...(topicLayout?.areas ?? []).map((area): Node => {
        const topic = topicById.get(area.id);
        const color = topic?.color ?? "#8ba1b5";
        const dimmed = (focusTopic && focusTopic !== area.id) || (focusId && !focusTopic);
        return {
          id: areaId(area.id),
          type: "topicArea",
          position: { x: area.x, y: area.y },
          data: {
            name: topic?.name ?? "Not in a topic yet",
            color,
            count: area.count,
            keywords: topic?.keywords ?? [],
          },
          selectable: false,
          zIndex: -1,
          style: {
            width: area.width,
            height: area.height,
            background: `${color}14`,
            border: `1.5px ${topic ? "solid" : "dashed"} ${color}${focusTopic === area.id ? "cc" : "55"}`,
            borderRadius: 26,
            opacity: dimmed ? 0.45 : 1,
            transition: "opacity 180ms ease, border-color 180ms ease",
          },
        };
      }),
      ...visibleGraphNodes.map((n): Node => {
        const isSelected = focusId === n.id;
        const isConnected = connectedNodeIds.has(n.id);
        const child = topicLayout?.children.get(n.id);
        const outOfTopic = focusTopic !== null && !topicMemberIds.has(n.id);
        return {
          id: n.id,
          ...(child ? { parentId: child.parent, extent: "parent" as const } : {}),
          position: child ? { x: child.x, y: child.y } : (graphPositions.get(n.id) ?? { x: 0, y: 0 }),
          data: { label: n.title, type: n.type },
          style: {
            background: isSelected ? "#1b4054" : isConnected ? "#153247" : "#122538",
            color: "#e5f1f7",
            border: `${isSelected ? 2 : 1}px solid ${typeColor(n.type)}`,
            borderRadius: 13,
            padding: "13px 15px",
            width: 230,
            minHeight: 76,
            fontSize: 13,
            lineHeight: 1.45,
            fontWeight: 600,
            whiteSpace: "normal",
            overflowWrap: "anywhere",
            boxShadow: isSelected
              ? `0 0 0 3px ${typeColor(n.type)}55, 0 0 30px ${typeColor(n.type)}88`
              : isConnected
                ? `0 0 18px ${typeColor(n.type)}55`
                : "0 8px 24px #02081166",
            opacity: (focusId && !isConnected) || (!focusId && outOfTopic) ? 0.14 : 1,
            transition: "opacity 180ms ease, box-shadow 180ms ease, background 180ms ease",
          },
        };
      }),
    ],
    [visibleGraphNodes, graphPositions, focusId, connectedNodeIds, topicLayout, topicById, focusTopic, topicMemberIds],
  );
  const edges = useMemo<Edge[]>(
    () =>
      graph.edges
        .filter((e) => graphNodeIds.has(e.source) && graphNodeIds.has(e.target))
        .map((e) => {
          const isConnected = connectedEdgeIds.has(e.id);
          return {
            id: e.id,
            source: e.source,
            target: e.target,
            animated: e.status === "suggested",
            markerEnd: { type: MarkerType.ArrowClosed },
            style: {
              stroke: isConnected
                ? e.status === "suggested"
                  ? "#f0c47f"
                  : "#8ee7ef"
                : e.status === "suggested"
                  ? "#d2a96e"
                  : "#4d94a8",
              strokeWidth: isConnected ? 3.5 : 1,
              opacity: focusId ? (isConnected ? 1 : 0.07) : 0.42,
              transition: "opacity 180ms ease, stroke-width 180ms ease",
            },
          };
        }),
    [graph.edges, graphNodeIds, focusId, connectedEdgeIds],
  );

  function navigate(next: Tab) {
    setTab(next);
    setCommandOpen(false);
  }
  async function capture(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const r = await fetch("/api/memories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          content,
          tags: tags
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
          source: "manual",
          type: captureType,
          fields: compactFields(captureFields),
          metadata: { capturedIn: "Neural Nexus" },
        }),
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        throw new Error(data.message ?? "Memory could not be saved");
      }
      setTitle("");
      setContent("");
      setTags("");
      setCaptureFields({});
      setNotice("Memory saved to your library");
      await refresh();
      setTab("Memories");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Capture failed");
    } finally {
      setBusy(false);
    }
  }
  async function extract() {
    if (busy) return;
    setBusy(true);
    setExtraction(null);
    try {
      const r = await fetch("/api/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: extractText, source: "manual" }),
      });
      const raw = await r.text();
      let data: any;
      try {
        data = raw ? JSON.parse(raw) : {};
      } catch {
        throw new Error(
          "Extraction service returned an unreadable response (HTTP " + r.status + "). Check the server logs.",
        );
      }
      if (!r.ok) throw new Error(data.message ?? data.error ?? "Extraction failed (HTTP " + r.status + ").");
      if (!data.jobId || !Array.isArray(data.memories))
        throw new Error("Extraction service returned an incomplete result. No memories were saved.");
      if (!data.memories.length)
        throw new Error("No usable memory candidates were found. Add more source context and try again.");
      setExtraction({
        ...data,
        candidates: data.memories.map((candidate: any, sourceIndex: number) => ({
          ...candidate,
          sourceIndex,
          selected: true,
        })),
      });
      setNotice("Found " + data.memories.length + " candidate memories. Review and edit before saving.");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Extraction failed. Check the server logs.");
    } finally {
      setBusy(false);
    }
  }
  async function approveExtraction() {
    if (!extraction?.jobId) return;
    setBusy(true);
    try {
      const candidates = (extraction.candidates ?? [])
        .filter((candidate: any) => candidate.selected)
        .map(({ selected, ...candidate }: any) => ({ ...candidate, fields: compactFields(candidate.fields ?? {}) }));
      if (!candidates.length) throw new Error("Select at least one candidate, or reject the extraction.");
      const r = await fetch(`/api/extract/${extraction.jobId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidates }),
      });
      const raw = await r.text();
      let data: any;
      try {
        data = raw ? JSON.parse(raw) : {};
      } catch {
        throw new Error("Approval service returned an unreadable response (HTTP " + r.status + ").");
      }
      if (!r.ok) throw new Error(data.message ?? data.error ?? "Could not approve extraction (HTTP " + r.status + ").");
      setExtraction(null);
      setExtractText("");
      await refresh();
      setNotice(
        "Saved " +
          (data.created ?? 0) +
          " memories and " +
          (data.relationships ?? 0) +
          " suggested relationships; skipped " +
          (data.rejected ?? 0) +
          ".",
      );
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Approval failed");
    } finally {
      setBusy(false);
    }
  }
  async function ask(event?: FormEvent) {
    event?.preventDefault();
    const prompt = question.trim();
    if (!prompt || busy) return;
    const userMessage: Message = { id: makeId(), role: "user", content: prompt };
    setMessages((prev) => [...prev, userMessage]);
    setQuestion("");
    setBusy(true);
    try {
      const r = await fetch("/api/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: prompt }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.message ?? "Nexus could not answer");
      setMessages((prev) => [
        ...prev,
        {
          id: makeId(),
          role: "assistant",
          content: data.answer ?? "I couldn't produce an answer.",
          sources: data.sources ?? [],
          caveats: data.caveats ?? [],
        },
      ]);
    } catch (e) {
      setMessages((prev) => [
        ...prev,
        { id: makeId(), role: "assistant", content: e instanceof Error ? e.message : "An unexpected error occurred." },
      ]);
    } finally {
      setBusy(false);
    }
  }
  async function saveMemory(id: string, edit: MemoryEdit) {
    const r = await fetch(`/api/memories/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(edit),
    });
    if (!r.ok) {
      const data = await r.json().catch(() => ({}));
      setNotice(data.message ?? "Unable to update memory");
      throw new Error(data.message ?? "Unable to update memory");
    }
    await refresh();
    setSelected((current) => (current?.id === id ? { ...current, ...edit } : current));
    setNotice("Memory updated");
  }
  async function topicRequest(url: string, method: string, body?: unknown) {
    const r = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.message ?? data.error ?? "Topic update failed");
    return data;
  }
  async function rebuildTopics() {
    setTopicBusy(true);
    try {
      const data = await topicRequest("/api/topics/rebuild", "POST", {});
      await refresh();
      setGroupBy("topic");
      setFocusTopic(null);
      setNotice(
        data.topicCount
          ? `Grouped ${data.assigned} memories into ${data.topicCount} topics using ${data.method === "embeddings" ? "semantic embeddings" : "keywords"}` +
              (data.aiNamed ? "; names suggested by AI." : ".") +
              (data.aiError ? " AI naming failed, so keyword names were used." : "")
          : "Add at least three memories to build topics.",
      );
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not build topics");
    } finally {
      setTopicBusy(false);
    }
  }
  async function renameTopic(id: string, name: string) {
    try {
      await topicRequest(`/api/topics/${id}`, "PATCH", { name });
      setRenamingTopic(null);
      await refresh();
      setNotice("Topic renamed. The name stays when topics are rebuilt.");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Rename failed");
    }
  }
  async function deleteTopic(id: string) {
    try {
      await topicRequest(`/api/topics/${id}`, "DELETE");
      if (focusTopic === id) setFocusTopic(null);
      await refresh();
      setNotice("Topic removed. Its memories are no longer in a topic.");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Delete failed");
    }
  }
  async function createTopic() {
    const name = newTopicName.trim();
    if (!name) return;
    try {
      await topicRequest("/api/topics", "POST", { name });
      setNewTopicName("");
      await refresh();
      setNotice(`Created “${name}”. Move memories into it from their detail panel.`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not create topic");
    }
  }
  async function moveMemoryTopic(memoryId: string, topicId: string | null) {
    try {
      await topicRequest(`/api/memories/${memoryId}/topic`, "PUT", { topicId });
      await refresh();
      setNotice(
        topicId
          ? "Memory moved. It will stay in this topic when topics are rebuilt."
          : "Memory removed from its topic.",
      );
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not move memory");
    }
  }
  async function reviewAmendment(id: string, status: "approved" | "rejected") {
    const r = await fetch(`/api/amendments/${id}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      setNotice(data.message ?? "Amendment could not be reviewed; the memory may have changed.");
      return;
    }
    await refresh();
    const latestResponse = await fetch("/api/memories");
    if (latestResponse.ok) {
      const latestData = await latestResponse.json();
      const latest = (latestData.memories ?? []).find((m: Memory) => m.id === (selected?.id ?? ""));
      if (latest) setSelected(latest);
    }
    setNotice(status === "approved" ? "Agent amendment approved and memory updated" : "Agent amendment rejected");
  }
  async function revertMemory(memoryId: string, versionId: string) {
    const r = await fetch(`/api/memories/${memoryId}/revert/${versionId}`, { method: "POST" });
    if (!r.ok) throw new Error("Could not restore memory version");
    await refresh();
    const response = await fetch("/api/memories");
    if (response.ok) {
      const data = await response.json();
      const latest = (data.memories ?? []).find((m: Memory) => m.id === memoryId);
      if (latest) setSelected(latest);
    }
    setNotice("Memory restored; previous state preserved in history");
  }
  async function mergeMemories(primaryId: string, duplicateId: string) {
    const r = await fetch("/api/memories/merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ primaryId, duplicateId }),
    });
    if (!r.ok) throw new Error("Memories could not be merged");
    await refresh();
    const response = await fetch("/api/memories");
    if (response.ok) {
      const data = await response.json();
      const updated = (data.memories ?? []).find((m: Memory) => m.id === primaryId);
      if (updated) setSelected(updated);
    }
    setNotice("Memories merged; duplicate archived and provenance retained");
  }
  async function shareMemory(id: string, shared: boolean) {
    const memory = memories.find((m) => m.id === id);
    if (!memory) throw new Error("Memory not found");
    const r = await fetch(`/api/memories/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ metadata: { ...(memory.metadata ?? {}), shared } }),
    });
    if (!r.ok) throw new Error("Sharing settings could not be updated");
    await refresh();
    const response = await fetch("/api/memories");
    if (response.ok) {
      const data = await response.json();
      const updated = (data.memories ?? []).find((m: Memory) => m.id === id);
      if (updated) setSelected(updated);
    }
    setNotice(shared ? "Memory shared with connected agents" : "Memory made private");
  }
  async function restoreMemory(id: string) {
    const r = await fetch(`/api/memories/${id}/restore`, { method: "POST" });
    if (!r.ok) throw new Error("Memory could not be restored");
    await refresh();
    const response = await fetch("/api/memories");
    if (response.ok) {
      const data = await response.json();
      const restored = (data.memories ?? []).find((m: Memory) => m.id === id);
      if (restored) setSelected(restored);
    }
    setNotice("Memory restored to active status");
  }
  async function deleteMemory(id: string) {
    if (
      !window.confirm("Archive this memory? It will leave active results but remain recoverable with its full history.")
    )
      return;
    const r = await fetch(`/api/memories/${id}`, { method: "DELETE" });
    if (!r.ok) {
      setNotice("Unable to delete memory");
      return;
    }
    setSelected(null);
    await refresh();
    setNotice("Memory archived; history and sources preserved");
  }
  async function connectMemories(sourceId: string, targetId: string, label: string) {
    const r = await fetch("/api/relationships", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sourceId, targetId, label: label.trim() || "related to" }),
    });
    if (!r.ok) throw new Error("Connection could not be created");
    await refresh();
    setNotice("Knowledge connection created");
  }
  async function openRelationshipReview(edge: Graph["edges"][number]) {
    const sourceNode = graph.nodes.find((n) => n.id === edge.source),
      targetNode = graph.nodes.find((n) => n.id === edge.target);
    const source = memories.find((m) => m.id === edge.source) ?? null,
      target = memories.find((m) => m.id === edge.target) ?? null;
    setRelationshipReview({ edgeId: edge.id, source, target, loading: !source || !target });
    const fetchMissing = async (id: string, nodeTitle: string) =>
      memories.find((m) => m.id === id) ??
      (await fetch(`/api/memories?q=${encodeURIComponent(nodeTitle)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => (d?.memories ?? []).find((m: Memory) => m.id === id) ?? null)
        .catch(() => null));
    const [loadedSource, loadedTarget] = await Promise.all([
      source ? Promise.resolve(source) : fetchMissing(edge.source, sourceNode?.title ?? ""),
      target ? Promise.resolve(target) : fetchMissing(edge.target, targetNode?.title ?? ""),
    ]);
    setRelationshipReview((current) =>
      current?.edgeId === edge.id
        ? { ...current, source: loadedSource, target: loadedTarget, loading: false }
        : current,
    );
  }
  async function reviewEdge(id: string, status: "accepted" | "rejected") {
    const r = await fetch(`/api/relationships/${id}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (!r.ok) {
      setNotice("Unable to update relationship");
      return;
    }
    setRelationshipReview(null);
    await refresh();
    setNotice(status === "accepted" ? "Connection approved" : "Connection denied");
  }
  function openSource(id: string, title: string) {
    const found = memories.find((m) => m.id === id);
    if (found) {
      setSelected(found);
      return;
    }
    void fetch(`/api/memories?q=${encodeURIComponent(title)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const match =
          (d?.memories ?? []).find((m: Memory) => m.id === id) ||
          (d?.memories ?? []).find((m: Memory) => m.title === title);
        if (match) setSelected(match);
        else setNotice("Source memory is unavailable");
      })
      .catch(() => setNotice("Source memory is unavailable"));
  }
  const titleMap: Record<Tab, string> = {
    Overview: "Your cognitive workspace",
    Memories: "Memory library",
    "Add knowledge": "Add knowledge",
    "Knowledge Graph": "Knowledge graph",
    "Ask Nexus": "Ask Nexus",
    Agents: "Connected agents",
  };

  return (
    <div className="app-shell">
      <Sidebar
        tab={tab}
        onNavigate={navigate}
        collapsed={collapsed}
        onToggle={() => setCollapsed((v) => !v)}
        connected={connected}
      />
      <main className={`main-shell ${collapsed ? "main-expanded" : ""}`}>
        <header className="topbar">
          <div className="topbar-title">
            <span className="eyebrow">NEURAL NEXUS / WORKSPACE</span>
            <h1>{titleMap[tab]}</h1>
          </div>
          <div className="topbar-actions">
            <button
              className="global-search"
              onClick={() => {
                setCommandQuery("");
                setCommandOpen(true);
              }}
            >
              <span>⌕</span>
              <span>Search or jump to…</span>
              <kbd>Ctrl K</kbd>
            </button>
            <span className={`system-status ${connected ? "is-online" : "is-offline"}`}>
              <i />
              {connected ? "All systems normal" : "Offline"}
            </span>
            <button className="avatar-button" title="Workspace settings" onClick={() => navigate("Agents")}>
              NN
            </button>
          </div>
        </header>
        <div className="page-content" key={tab}>
          {tab === "Overview" && (
            <section className="page-stack overview-page">
              <div className="welcome-row">
                <div>
                  <span className="eyebrow">OVERVIEW</span>
                  <h2>Knowledge that compounds.</h2>
                  <p>Your memories, relationships, and connected agents in one place.</p>
                </div>
                <button
                  className="button-primary"
                  onClick={() => {
                    setCaptureMode("manual");
                    navigate("Add knowledge");
                  }}
                >
                  ＋ Add knowledge
                </button>
              </div>
              <div className="metric-grid">
                <article className="metric-card">
                  <span className="metric-icon">◈</span>
                  <small>ACTIVE MEMORIES</small>
                  <b>{(stats.memories ?? memories.length).toLocaleString()}</b>
                  <span>Stored knowledge</span>
                </article>
                <article className="metric-card">
                  <span className="metric-icon">⌘</span>
                  <small>CONNECTIONS</small>
                  <b>{(stats.relationships ?? graph.edges.length).toLocaleString()}</b>
                  <span>Knowledge relationships</span>
                </article>
                <article className="metric-card">
                  <span className="metric-icon">⌁</span>
                  <small>INDEXED VECTORS</small>
                  <b>{(stats.embedded ?? 0).toLocaleString()}</b>
                  <span>Available for semantic recall</span>
                </article>
                <article className="metric-card">
                  <span className="metric-icon">⇄</span>
                  <small>CONNECTED AGENTS</small>
                  <b>{stats.agents?.length ?? 0}</b>
                  <span>{stats.aiConfigured ? "AI services configured" : "AI services not configured"}</span>
                </article>
              </div>
              <div className="overview-grid">
                <section className="surface-card recent-card">
                  <div className="section-heading">
                    <div>
                      <span className="eyebrow">RECENT KNOWLEDGE</span>
                      <h3>Recently updated</h3>
                    </div>
                    <button className="text-action" onClick={() => navigate("Memories")}>
                      View library <span>→</span>
                    </button>
                  </div>
                  {loading && recent.length === 0 ? (
                    <div className="skeleton-stack">
                      {[1, 2, 3].map((n) => (
                        <div className="skeleton-memory" key={n}>
                          <i />
                          <b />
                          <span />
                          <span />
                        </div>
                      ))}
                    </div>
                  ) : recent.length ? (
                    recent.map((m) => (
                      <button className="recent-row" key={m.id} onClick={() => setSelected(m)}>
                        <span className="memory-type-dot" data-type={m.type} />
                        <span className="recent-copy">
                          <b>{m.title}</b>
                          <small>
                            {m.type} · {m.source}
                          </small>
                        </span>
                        <time>
                          {new Date(m.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                        </time>
                        <span className="row-chevron">›</span>
                      </button>
                    ))
                  ) : (
                    <div className="empty-inline">
                      <b>Your memory library is empty.</b>
                      <p>Capture a decision or extract knowledge from a conversation to begin.</p>
                    </div>
                  )}
                </section>
                <section className="surface-card quick-card">
                  <span className="eyebrow">QUICK ACCESS</span>
                  <h3>Work with your knowledge</h3>
                  <button className="quick-action" onClick={() => navigate("Memories")}>
                    <span className="quick-glyph">◈</span>
                    <span>
                      <b>Browse memories</b>
                      <small>Search and refine stored knowledge</small>
                    </span>
                    <span>→</span>
                  </button>
                  <button className="quick-action" onClick={() => navigate("Knowledge Graph")}>
                    <span className="quick-glyph">⌘</span>
                    <span>
                      <b>Explore connections</b>
                      <small>Discover relationships between ideas</small>
                    </span>
                    <span>→</span>
                  </button>
                  <button className="quick-action" onClick={() => navigate("Ask Nexus")}>
                    <span className="quick-glyph">◎</span>
                    <span>
                      <b>Ask Nexus</b>
                      <small>Get grounded answers with sources</small>
                    </span>
                    <span>→</span>
                  </button>
                  <button className="quick-action" onClick={() => navigate("Add knowledge")}>
                    <span className="quick-glyph">✧</span>
                    <span>
                      <b>Extract knowledge</b>
                      <small>Turn notes into reviewable memories</small>
                    </span>
                    <span>→</span>
                  </button>
                </section>
              </div>
              <section className="surface-card health-panel">
                <div className="section-heading">
                  <div>
                    <span className="eyebrow">SYSTEM INTEGRITY</span>
                    <h3>Memory health</h3>
                    <p className="health-subtitle">Coverage, extraction reliability, and data quality at a glance.</p>
                  </div>
                  <span className={health ? "health-status health-status-good" : "health-status"}>
                    {health ? "Diagnostics live" : "Loading diagnostics"}
                  </span>
                </div>
                <div className="health-metrics">
                  <div>
                    <small>VECTOR COVERAGE</small>
                    <b>{Math.round((health?.memories?.embeddingCoverage ?? 0) * 100)}%</b>
                    <span>
                      {health?.memories?.embedded ?? 0} of {health?.memories?.active ?? 0} active memories indexed
                    </span>
                  </div>
                  <div>
                    <small>FAILED EXTRACTIONS</small>
                    <b>{health?.extractions?.byStatus?.find((x: any) => x.status === "failed")?.count ?? 0}</b>
                    <span>Provider or parsing failures recorded</span>
                  </div>
                  <div>
                    <small>PENDING RELATIONSHIPS</small>
                    <b>{health?.relationships?.find((x: any) => x.status === "suggested")?.count ?? 0}</b>
                    <span>Awaiting owner review</span>
                  </div>
                  <div>
                    <small>DUPLICATE CANDIDATES</small>
                    <b>{duplicatePairs.length}</b>
                    <span>Exact and near matches to inspect</span>
                  </div>
                </div>
                <div className="health-provider-row">
                  <div>
                    <span className="eyebrow">PROVIDER CONFIGURATION</span>
                    {(health?.providers?.chatProviders ?? []).map((provider: any) => (
                      <span className="provider-chip" key={provider.provider}>
                        <i className={provider.configured ? "provider-ready" : "provider-missing"} />
                        {provider.provider} · {provider.configured ? "configured" : "not configured"}
                      </span>
                    ))}
                    <span className="provider-chip">
                      <i className={health?.providers?.embedding?.configured ? "provider-ready" : "provider-missing"} />
                      Embeddings ·{" "}
                      {health?.providers?.embedding?.configured ? health.providers.embedding.model : "not configured"}
                    </span>
                  </div>
                </div>
                {health?.extractions?.recent?.some((job: any) => job.status === "failed") && (
                  <div className="health-alert">
                    <b>Recent extraction failure</b>
                    <span>
                      {health.extractions.recent.find((job: any) => job.status === "failed")?.error ??
                        "See diagnostics for details"}
                    </span>
                  </div>
                )}
                {duplicatePairs.length > 0 && (
                  <div className="health-duplicates">
                    <div className="health-duplicates-heading">
                      <b>Potential duplicates</b>
                      <span>Review before merging</span>
                    </div>
                    {duplicatePairs.slice(0, 4).map((pair: any) => (
                      <div className="health-duplicate-row" key={pair.left.id + pair.right.id}>
                        <div>
                          <b>{pair.left.title}</b>
                          <span>and</span>
                          <b>{pair.right.title}</b>
                        </div>
                        <span className="duplicate-score">
                          {pair.kind === "exact" ? "Exact" : Math.round(pair.score * 100) + "% similar"}
                        </span>
                        <button className="text-action" onClick={() => setSelected(pair.left)}>
                          Inspect
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
              <section className="surface-card agent-strip">
                <div>
                  <span className="eyebrow">AGENT NETWORK</span>
                  <h3>Connected intelligence</h3>
                  <p>Neural Nexus provides a persistent memory layer for your AI agents.</p>
                </div>
                <div className="agent-strip-right">
                  <b>{stats.agents?.length ?? 0}</b>
                  <span>registered agents</span>
                  <button className="button-secondary" onClick={() => navigate("Agents")}>
                    Manage agents
                  </button>
                </div>
              </section>
            </section>
          )}

          {tab === "Memories" && (
            <MemoryLibrary
              memories={memories}
              query={query}
              onQuery={setQuery}
              onSelect={setSelected}
              loading={loading}
            />
          )}

          {tab === "Add knowledge" && (
            <section className="page-stack narrow-page">
              <div className="page-heading">
                <div>
                  <span className="eyebrow">KNOWLEDGE INGESTION</span>
                  <h2>Bring useful context into Nexus.</h2>
                  <p>Capture a single durable memory or extract several candidates from source material.</p>
                </div>
              </div>
              <div className="segmented-tabs">
                <button className={captureMode === "manual" ? "active" : ""} onClick={() => setCaptureMode("manual")}>
                  ＋ Manual capture
                </button>
                <button className={captureMode === "extract" ? "active" : ""} onClick={() => setCaptureMode("extract")}>
                  ✧ AI extraction
                </button>
              </div>
              {captureMode === "manual" ? (
                <section className="surface-card form-card">
                  <div className="form-intro">
                    <span className="eyebrow">MANUAL MEMORY</span>
                    <h3>Save something worth keeping.</h3>
                    <p>
                      Prefer specific, durable facts. Include enough context that an agent can use this memory later.
                    </p>
                  </div>
                  <form onSubmit={capture} className="form-stack">
                    <label className="form-field">
                      MEMORY TITLE
                      <input
                        required
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="A decision, preference, useful fact…"
                        maxLength={300}
                      />
                    </label>
                    <label className="form-field">
                      CONTENT
                      <textarea
                        required
                        rows={8}
                        value={content}
                        onChange={(e) => setContent(e.target.value)}
                        placeholder="Write the context. Preserve important nuance and uncertainty."
                      />
                    </label>
                    <TypeSelect
                      templates={templates}
                      value={captureType}
                      onChange={(next) => {
                        setCaptureType(next);
                        setCaptureFields((current) => fitFields(templates, next, current));
                      }}
                    />
                    {templateFor(templates, captureType) && (
                      <TemplateFieldsEditor
                        template={templateFor(templates, captureType)!}
                        value={captureFields}
                        onChange={setCaptureFields}
                      />
                    )}
                    <label className="form-field">
                      TAGS <span className="field-hint">Comma separated</span>
                      <input
                        value={tags}
                        onChange={(e) => setTags(e.target.value)}
                        placeholder="project, decision, preference"
                      />
                    </label>
                    <div className="form-footer">
                      <span>Saved memories become available to connected agents.</span>
                      <button className="button-primary" disabled={busy || !title.trim() || !content.trim()}>
                        {busy ? "Saving…" : "Save memory"}
                      </button>
                    </div>
                  </form>
                </section>
              ) : (
                <section className="surface-card form-card">
                  <div className="form-intro">
                    <span className="eyebrow">AI-ASSISTED EXTRACTION</span>
                    <h3>Turn conversations into durable knowledge.</h3>
                    <p>
                      Paste source material. Nexus proposes facts, preferences, decisions, and relationships. Nothing is
                      stored until you approve it.
                    </p>
                  </div>
                  <label className="form-field">
                    SOURCE TEXT
                    <textarea
                      rows={11}
                      value={extractText}
                      onChange={(e) => setExtractText(e.target.value)}
                      placeholder="Paste conversation, meeting notes, project history, or agent context…"
                    />
                  </label>
                  <div className="form-footer">
                    <span>{extractText.length.toLocaleString()} characters · minimum 20</span>
                    <button
                      className="button-primary"
                      disabled={busy || extractText.trim().length < 20}
                      onClick={() => void extract()}
                    >
                      {busy ? "Analyzing…" : "Extract candidate memories"}
                    </button>
                  </div>
                  {extraction && (
                    <div className="extraction-review">
                      <div className="section-heading">
                        <div>
                          <span className="eyebrow">REVIEW BEFORE SAVING</span>
                          <h3>{extraction.candidates?.length ?? 0} proposed memories</h3>
                        </div>
                        <span className="review-badge">
                          {extraction.candidates?.filter((m: any) => m.selected).length ?? 0} selected
                        </span>
                      </div>
                      {extraction.candidates?.map((m: any) => (
                        <article className="candidate-row candidate-row-editable" key={m.sourceIndex}>
                          <div className="candidate-editor">
                            <label className="candidate-select">
                              <input
                                type="checkbox"
                                checked={!!m.selected}
                                onChange={(e) =>
                                  setExtraction((current: any) => ({
                                    ...current,
                                    candidates: current.candidates.map((candidate: any) =>
                                      candidate.sourceIndex === m.sourceIndex
                                        ? { ...candidate, selected: e.target.checked }
                                        : candidate,
                                    ),
                                  }))
                                }
                              />{" "}
                              Include
                            </label>
                            <label className="form-field">
                              TITLE
                              <input
                                value={m.title}
                                maxLength={300}
                                onChange={(e) =>
                                  setExtraction((current: any) => ({
                                    ...current,
                                    candidates: current.candidates.map((candidate: any) =>
                                      candidate.sourceIndex === m.sourceIndex
                                        ? { ...candidate, title: e.target.value }
                                        : candidate,
                                    ),
                                  }))
                                }
                              />
                            </label>
                            <label className="form-field">
                              CONTENT
                              <textarea
                                rows={3}
                                value={m.content}
                                onChange={(e) =>
                                  setExtraction((current: any) => ({
                                    ...current,
                                    candidates: current.candidates.map((candidate: any) =>
                                      candidate.sourceIndex === m.sourceIndex
                                        ? { ...candidate, content: e.target.value }
                                        : candidate,
                                    ),
                                  }))
                                }
                              />
                            </label>
                            <label className="form-field">
                              TAGS
                              <input
                                value={(m.tags ?? []).join(", ")}
                                onChange={(e) =>
                                  setExtraction((current: any) => ({
                                    ...current,
                                    candidates: current.candidates.map((candidate: any) =>
                                      candidate.sourceIndex === m.sourceIndex
                                        ? {
                                            ...candidate,
                                            tags: e.target.value
                                              .split(",")
                                              .map((tag: string) => tag.trim())
                                              .filter(Boolean)
                                              .slice(0, 40),
                                          }
                                        : candidate,
                                    ),
                                  }))
                                }
                              />
                            </label>
                            <TypeSelect
                              templates={templates}
                              value={m.type}
                              onChange={(next) =>
                                setExtraction((current: any) => ({
                                  ...current,
                                  candidates: current.candidates.map((candidate: any) =>
                                    candidate.sourceIndex === m.sourceIndex
                                      ? {
                                          ...candidate,
                                          type: next,
                                          fields: fitFields(templates, next, candidate.fields),
                                        }
                                      : candidate,
                                  ),
                                }))
                              }
                            />
                            {templateFor(templates, m.type) && (
                              <TemplateFieldsEditor
                                template={templateFor(templates, m.type)!}
                                value={m.fields ?? {}}
                                onChange={(fields) =>
                                  setExtraction((current: any) => ({
                                    ...current,
                                    candidates: current.candidates.map((candidate: any) =>
                                      candidate.sourceIndex === m.sourceIndex ? { ...candidate, fields } : candidate,
                                    ),
                                  }))
                                }
                              />
                            )}
                            <small>{Math.round((m.confidence ?? 0) * 100)}% confidence</small>
                          </div>
                        </article>
                      ))}
                      <div className="form-footer">
                        <span>Excluded candidates will not be saved.</span>
                        <div className="suggestion-actions">
                          <button
                            className="button-secondary"
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                const r = await fetch(`/api/extract/${extraction.jobId}/reject`, { method: "POST" });
                                const data = await r.json().catch(() => ({}));
                                if (!r.ok) throw new Error(data.message ?? "Could not reject extraction");
                                setExtraction(null);
                                setNotice("Extraction rejected; no memories were saved.");
                              } catch (error) {
                                setNotice(error instanceof Error ? error.message : "Rejection failed");
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            Reject all
                          </button>
                          <button
                            className="button-primary"
                            disabled={busy || !extraction.candidates?.some((m: any) => m.selected)}
                            onClick={() => void approveExtraction()}
                          >
                            {busy ? "Saving…" : "Approve selected"}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </section>
              )}
            </section>
          )}

          {tab === "Knowledge Graph" && (
            <section className="page-stack graph-page">
              <div className="page-heading">
                <div>
                  <span className="eyebrow">RELATIONSHIP MAP</span>
                  <h2>See how your knowledge connects.</h2>
                  <p>Explore clusters, inspect relationships, and review suggested connections.</p>
                </div>
                <div className="graph-count">
                  <b>{visibleGraphNodes.length}</b>
                  <span>nodes</span>
                  <b>{edges.length}</b>
                  <span>links</span>
                </div>
              </div>
              <div className="graph-toolbar">
                <label className="search-field">
                  <span>⌕</span>
                  <input
                    value={graphQuery}
                    onChange={(e) => setGraphQuery(e.target.value)}
                    placeholder="Find a memory or entity…"
                  />
                </label>
                <select value={graphType} onChange={(e) => setGraphType(e.target.value)}>
                  <option value="all">All memory types</option>
                  {graphTypes.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <div className="segmented-tabs graph-group-toggle" role="group" aria-label="Group graph by">
                  <button
                    className={byTopic ? "active" : ""}
                    onClick={() => setGroupBy("topic")}
                    disabled={!topics.length}
                  >
                    Topics
                  </button>
                  <button className={!byTopic ? "active" : ""} onClick={() => setGroupBy("type")}>
                    Types
                  </button>
                </div>
                <button className="button-secondary" disabled={topicBusy} onClick={() => void rebuildTopics()}>
                  {topicBusy ? "Grouping…" : topics.length ? "↻ Rebuild topics" : "✧ Build topics"}
                </button>
                <button
                  className="button-secondary"
                  onClick={() => {
                    setFocusId(null);
                    setFocusTopic(null);
                  }}
                >
                  Clear selection
                </button>
              </div>
              {!topics.length && (
                <div className="topic-callout">
                  <b>Group memories into topics.</b> Nexus can cluster your memories into themes like “Health” or “House
                  move” and draw each one as an area on the map. Choose <i>Build topics</i> to start.
                </div>
              )}
              {byTopic && (
                <div className="graph-legend topic-legend">
                  {topics.map((t) => (
                    <button
                      key={t.id}
                      className={focusTopic === t.id ? "selected" : ""}
                      onClick={() => {
                        setFocusId(null);
                        setFocusTopic(focusTopic === t.id ? null : t.id);
                      }}
                      title={t.description ?? t.keywords.join(", ")}
                    >
                      <i style={{ background: t.color }} />
                      {t.name} <span className="legend-count">{t.memoryCount}</span>
                    </button>
                  ))}
                  {unassignedCount > 0 && (
                    <button
                      className={focusTopic === UNASSIGNED ? "selected" : ""}
                      onClick={() => setFocusTopic(focusTopic === UNASSIGNED ? null : UNASSIGNED)}
                      title="Memories added since topics were last built"
                    >
                      <i className="legend-unassigned" />
                      Not in a topic <span className="legend-count">{unassignedCount}</span>
                    </button>
                  )}
                </div>
              )}
              <div className="graph-legend">
                {graphTypes.map((t) => (
                  <button
                    key={t}
                    className={graphType === t ? "selected" : ""}
                    onClick={() => setGraphType(graphType === t ? "all" : t)}
                  >
                    <i style={{ background: typeColor(t) }} />
                    {t}
                  </button>
                ))}
              </div>
              <div className="graph-workspace">
                <div className="graph-canvas">
                  <ReactFlow
                    // Remount when the layout changes so fitView frames the new arrangement.
                    key={byTopic ? `topics:${topics.map((t) => t.id).join(",")}` : "types"}
                    nodes={nodes}
                    edges={edges}
                    nodeTypes={nodeTypes}
                    fitView
                    fitViewOptions={{ padding: 0.18, minZoom: 0.05, maxZoom: 1.4 }}
                    minZoom={0.05}
                    maxZoom={2.2}
                    onNodeClick={(_, node) => {
                      if (node.type === "topicArea") {
                        const id = node.id.slice(areaId("").length);
                        setFocusId(null);
                        setFocusTopic(focusTopic === id ? null : id);
                        return;
                      }
                      setFocusId(node.id);
                      const m = memories.find((x) => x.id === node.id);
                      if (m) setSelected(m);
                    }}
                    onPaneClick={() => {
                      setFocusId(null);
                      setFocusTopic(null);
                    }}
                    onEdgeClick={(_, edge) => {
                      const item = graph.edges.find((e) => e.id === edge.id);
                      if (item) {
                        const m = memories.find((x) => x.id === item.source);
                        if (m) setSelected(m);
                      }
                    }}
                  >
                    <Background color="#243b4e" gap={26} size={1} />
                    <Controls />
                    <MiniMap
                      nodeColor={(n) =>
                        n.type === "topicArea" ? `${String(n.data.color)}33` : typeColor(String(n.data.type ?? "fact"))
                      }
                      maskColor="#07111dcc"
                    />
                  </ReactFlow>
                </div>
                <aside className="graph-inspector">
                  <span className="eyebrow">GRAPH INSPECTOR</span>
                  <h3>
                    {focusId
                      ? graph.nodes.find((n) => n.id === focusId)?.title
                      : focusTopic
                        ? (topicById.get(focusTopic)?.name ?? "Not in a topic yet")
                        : "Explore a memory"}
                  </h3>
                  <p>
                    {focusId
                      ? `${visibleGraphNodes.filter((n) => n.id !== focusId && connectedNodeIds.has(n.id)).length} visible connected memories highlighted. Select another node to explore its connections.`
                      : focusTopic
                        ? (topicById.get(focusTopic)?.description ??
                          `${topicMemberIds.size} memories in this area. Select one to see its connections.`)
                        : byTopic
                          ? "Choose a topic area or legend entry to spotlight it, or a memory to highlight its connections."
                          : "Choose a node to highlight every directly connected memory and relationship."}
                  </p>
                  {!focusId && focusTopic && (topicById.get(focusTopic)?.keywords.length ?? 0) > 0 && (
                    <div className="tag-row">
                      {topicById.get(focusTopic)!.keywords.map((k) => (
                        <span className="tag" key={k}>
                          {k}
                        </span>
                      ))}
                    </div>
                  )}
                  {focusId && (
                    <button
                      className="button-secondary full-button"
                      onClick={() => {
                        const m = memories.find((x) => x.id === focusId);
                        if (m) setSelected(m);
                      }}
                    >
                      Open memory details
                    </button>
                  )}
                  <div className="inspector-divider" />
                  <small>RELATIONSHIPS NEEDING REVIEW</small>
                  <b className="pending-count">{pendingEdges.length}</b>
                  <span className="muted-copy">Suggested links are not confirmed until approved.</span>
                </aside>
              </div>
              {topics.length > 0 && (
                <section className="surface-card topics-card">
                  <div className="section-heading">
                    <div>
                      <span className="eyebrow">TOPIC MAP</span>
                      <h3>Topics</h3>
                    </div>
                    <span className="review-badge">
                      {topics.length} topics · grouped by {topics[0]?.method === "embeddings" ? "meaning" : "keywords"}
                    </span>
                  </div>
                  <p className="muted-copy">
                    Rename a topic to keep its name, or move a memory from its detail panel to pin it in place. Both
                    survive a rebuild.
                    {unassignedCount > 0 &&
                      ` ${unassignedCount} ${unassignedCount === 1 ? "memory isn't" : "memories aren't"} in a topic yet. Rebuild to place ${unassignedCount === 1 ? "it" : "them"}.`}
                  </p>
                  <div className="topic-list">
                    {topics.map((t) => (
                      <div className="topic-row" key={t.id}>
                        <i style={{ background: t.color }} />
                        {renamingTopic?.id === t.id ? (
                          <form
                            className="topic-rename"
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (renamingTopic.name.trim()) void renameTopic(t.id, renamingTopic.name.trim());
                            }}
                          >
                            <input
                              autoFocus
                              maxLength={60}
                              value={renamingTopic.name}
                              aria-label="Topic name"
                              onChange={(e) => setRenamingTopic({ id: t.id, name: e.target.value })}
                              onKeyDown={(e) => e.key === "Escape" && setRenamingTopic(null)}
                            />
                            <button className="button-primary" disabled={!renamingTopic.name.trim()}>
                              Save
                            </button>
                            <button type="button" className="button-quiet" onClick={() => setRenamingTopic(null)}>
                              Cancel
                            </button>
                          </form>
                        ) : (
                          <button
                            className="topic-name"
                            onClick={() => {
                              setFocusId(null);
                              setFocusTopic(t.id);
                            }}
                          >
                            <b>{t.name}</b>
                            <small>
                              {t.memoryCount} {t.memoryCount === 1 ? "memory" : "memories"}
                              {t.keywords.length ? ` · ${t.keywords.slice(0, 4).join(", ")}` : ""}
                            </small>
                          </button>
                        )}
                        {renamingTopic?.id !== t.id && (
                          <div className="topic-actions">
                            <button
                              className="button-quiet"
                              onClick={() => setRenamingTopic({ id: t.id, name: t.name })}
                            >
                              Rename
                            </button>
                            <button
                              className="button-quiet"
                              onClick={() => {
                                if (window.confirm(`Remove the topic “${t.name}”? Its memories are kept.`))
                                  void deleteTopic(t.id);
                              }}
                            >
                              Remove
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  <form
                    className="topic-create"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void createTopic();
                    }}
                  >
                    <input
                      value={newTopicName}
                      maxLength={60}
                      onChange={(e) => setNewTopicName(e.target.value)}
                      placeholder="New topic name…"
                      aria-label="New topic name"
                    />
                    <button className="button-secondary" disabled={!newTopicName.trim()}>
                      Add topic
                    </button>
                  </form>
                </section>
              )}
              <section className="surface-card suggestions-card">
                <div className="section-heading">
                  <div>
                    <span className="eyebrow">RELATIONSHIP REVIEW</span>
                    <h3>Suggested connections</h3>
                  </div>
                  <span className="review-badge">{pendingEdges.length} pending</span>
                </div>
                {pendingEdges.length ? (
                  pendingEdges.slice(0, 12).map((edge) => {
                    const isOpen = relationshipReview?.edgeId === edge.id;
                    const sourceTitle = graph.nodes.find((n) => n.id === edge.source)?.title ?? "Memory";
                    const targetTitle = graph.nodes.find((n) => n.id === edge.target)?.title ?? "Memory";
                    return (
                      <div className={`suggestion-review-item ${isOpen ? "is-open" : ""}`} key={edge.id}>
                        <button
                          className="suggestion-row suggestion-row-trigger"
                          aria-expanded={isOpen}
                          onClick={() => (isOpen ? setRelationshipReview(null) : void openRelationshipReview(edge))}
                        >
                          <span className="suggestion-pair">
                            <b>{sourceTitle}</b>
                            <span>→ {edge.label} →</span>
                            <b>{targetTitle}</b>
                          </span>
                          <span className="suggestion-open-hint">
                            {isOpen ? "Close review" : "Review memories"} <span>{isOpen ? "−" : "＋"}</span>
                          </span>
                        </button>
                        {isOpen && (
                          <div className="relationship-detail">
                            <div className="relationship-detail-heading">
                              <div>
                                <span className="eyebrow">PROPOSED RELATIONSHIP</span>
                                <p>
                                  <b>{sourceTitle}</b> <span>— {edge.label} —</span> <b>{targetTitle}</b>
                                </p>
                              </div>
                              <span className="review-badge">Awaiting decision</span>
                            </div>
                            {relationshipReview.loading && (
                              <p className="relationship-loading">Loading the full memory records…</p>
                            )}
                            <div className="relationship-memory-grid">
                              <article className="relationship-memory">
                                <span className="eyebrow">MEMORY A</span>
                                <h4>{relationshipReview.source?.title ?? sourceTitle}</h4>
                                <p>
                                  {relationshipReview.source?.content ??
                                    (relationshipReview.loading
                                      ? ""
                                      : "Full memory content is unavailable in the current library results.")}
                                </p>
                                {relationshipReview.source && (
                                  <small>
                                    {relationshipReview.source.type} ·{" "}
                                    {relationshipReview.source.source || "Unknown source"}
                                  </small>
                                )}
                              </article>
                              <article className="relationship-memory">
                                <span className="eyebrow">MEMORY B</span>
                                <h4>{relationshipReview.target?.title ?? targetTitle}</h4>
                                <p>
                                  {relationshipReview.target?.content ??
                                    (relationshipReview.loading
                                      ? ""
                                      : "Full memory content is unavailable in the current library results.")}
                                </p>
                                {relationshipReview.target && (
                                  <small>
                                    {relationshipReview.target.type} ·{" "}
                                    {relationshipReview.target.source || "Unknown source"}
                                  </small>
                                )}
                              </article>
                            </div>
                            <div className="relationship-detail-footer">
                              <span>Review both memories before confirming this connection.</span>
                              <div className="suggestion-actions">
                                <button
                                  className="button-secondary"
                                  onClick={() => void reviewEdge(edge.id, "rejected")}
                                >
                                  Deny suggestion
                                </button>
                                <button className="button-primary" onClick={() => void reviewEdge(edge.id, "accepted")}>
                                  Approve connection
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                ) : (
                  <p className="empty-copy">No suggested connections are waiting for review.</p>
                )}
              </section>
            </section>
          )}

          {tab === "Ask Nexus" && (
            <section className="page-stack ask-page">
              <div className="page-heading">
                <div>
                  <span className="eyebrow">GROUNDED REASONING</span>
                  <h2>Ask what your knowledge knows.</h2>
                  <p>Answers are grounded in stored memories and include their source records.</p>
                </div>
                <button className="button-secondary" onClick={() => setContextOpen((v) => !v)}>
                  {contextOpen ? "Hide context" : "Show context"}
                </button>
              </div>
              <div className={`ask-layout ${contextOpen ? "with-context" : ""}`}>
                <section className="surface-card chat-panel">
                  <div className="chat-header">
                    <div>
                      <span className="nexus-orb">N</span>
                      <span>
                        <b>Nexus</b>
                        <small>Memory-grounded assistant</small>
                      </span>
                    </div>
                    <button className="text-action" onClick={() => setMessages([])}>
                      Clear conversation
                    </button>
                  </div>
                  <div className="chat-scroll">
                    {messages.length === 0 ? (
                      <div className="chat-empty">
                        <div className="large-orb">N</div>
                        <h3>Start with a question.</h3>
                        <p>Nexus searches your stored memories and explains what it can support.</p>
                        <div className="prompt-suggestions">
                          {[
                            "What decisions have I made recently?",
                            "What do I know about my current projects?",
                            "Which preferences should my agents remember?",
                          ].map((q) => (
                            <button key={q} onClick={() => setQuestion(q)}>
                              {q}
                              <span>↗</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      messages.map((m) => (
                        <article className={`chat-message ${m.role}`} key={m.id}>
                          <span className="message-avatar">{m.role === "user" ? "YOU" : "N"}</span>
                          <div className="message-body">
                            <small>{m.role === "user" ? "YOU" : "NEXUS"}</small>
                            <p>{m.content}</p>
                            {m.caveats?.map((c) => (
                              <div className="caveat" key={c}>
                                {c}
                              </div>
                            ))}
                            {m.sources && m.sources.length > 0 && (
                              <div className="inline-sources">
                                <span>USED {m.sources.length} SOURCES</span>
                                {m.sources.map((s) => (
                                  <button key={s.id} onClick={() => openSource(s.id, s.title)}>
                                    {s.title} ↗
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        </article>
                      ))
                    )}
                    {busy && (
                      <div className="typing-indicator">
                        <i />
                        <i />
                        <i /> <span>Searching memory context…</span>
                      </div>
                    )}
                  </div>
                  <form className="chat-composer" onSubmit={(e) => void ask(e)}>
                    <textarea
                      rows={2}
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void ask();
                        }
                      }}
                      placeholder="Ask about a decision, project, person, or preference…"
                    />
                    <div>
                      <span>Enter to send · Shift + Enter for a new line</span>
                      <button className="button-primary" disabled={busy || !question.trim()}>
                        {busy ? "Thinking…" : "Ask Nexus ↗"}
                      </button>
                    </div>
                  </form>
                </section>
                {contextOpen && (
                  <aside className="surface-card context-panel">
                    <span className="eyebrow">MEMORY CONTEXT</span>
                    <h3>Sources and retrieval</h3>
                    <p>
                      Source memories used to support the latest answer appear here. Open any source to inspect the
                      original record.
                    </p>
                    {[...messages]
                      .reverse()
                      .find((m) => m.role === "assistant" && m.sources?.length)
                      ?.sources?.map((source) => (
                        <button
                          className="context-source"
                          key={source.id}
                          onClick={() => openSource(source.id, source.title)}
                        >
                          <span>◈</span>
                          <b>{source.title}</b>
                          <small>Open source →</small>
                        </button>
                      )) ?? (
                      <div className="context-empty">
                        No sources yet. Ask a question to see which memories Nexus retrieves.
                      </div>
                    )}
                    <div className="context-note">
                      <b>Transparency</b>
                      <p>
                        Answers should distinguish stored facts from uncertainty. Always inspect the source memory when
                        a detail matters.
                      </p>
                    </div>
                  </aside>
                )}
              </div>
            </section>
          )}

          {tab === "Agents" && (
            <section className="page-stack narrow-page">
              <div className="page-heading">
                <div>
                  <span className="eyebrow">AGENT NETWORK</span>
                  <h2>Persistent memory for your agents.</h2>
                  <p>Each agent uses an isolated memory space and a unique bearer token.</p>
                </div>
              </div>
              <section className="surface-card agents-card">
                <div className="section-heading">
                  <div>
                    <span className="eyebrow">REGISTERED AGENTS</span>
                    <h3>Agent activity</h3>
                  </div>
                  <span className="review-badge">{stats.agents?.length ?? 0} agents</span>
                </div>
                {stats.agents?.length ? (
                  stats.agents.map((agent) => (
                    <div className="agent-row" key={agent.id}>
                      <span className="agent-avatar">{agent.id.slice(0, 2).toUpperCase()}</span>
                      <div>
                        <b>{agent.id}</b>
                        <small>
                          {agent.lastActive ? new Date(agent.lastActive).toLocaleString() : "Activity unavailable"}
                        </small>
                      </div>
                      <strong>{agent.memoryCount.toLocaleString()} memories</strong>
                    </div>
                  ))
                ) : (
                  <div className="empty-inline">
                    <b>No agent activity recorded yet.</b>
                    <p>Configure a unique 32+ character secret for each agent in AGENT_API_KEYS.</p>
                  </div>
                )}
              </section>
              <section className="surface-card api-card">
                <span className="eyebrow">INTEGRATION</span>
                <h3>Connect an agent</h3>
                <p>
                  Send HTTPS requests to the Neural Nexus agent API. Authentication is handled server-side; never expose
                  an agent secret in frontend code.
                </p>
                <pre>
                  POST /api/v1/memories{"\n"}POST /api/v1/memories/batch{"\n"}POST /api/v1/recall{"\n"}POST
                  /api/v1/recall/answer{"\n"}POST /api/v1/relationships
                </pre>
                <div className="api-note">
                  Agent identity is derived from the bearer token. Memories are scoped to the authenticated agent.
                </div>
              </section>
            </section>
          )}
        </div>
      </main>
      <MemoryDrawer
        memory={selected}
        memories={memories}
        graph={graph}
        onClose={() => setSelected(null)}
        onSave={saveMemory}
        onDelete={deleteMemory}
        onConnect={connectMemories}
        onReviewAmendment={reviewAmendment}
        onRevert={revertMemory}
        onMerge={mergeMemories}
        onShare={shareMemory}
        onRestore={restoreMemory}
        templates={templates}
        topics={topics}
        onMoveTopic={moveMemoryTopic}
      />
      <CommandBar
        open={commandOpen}
        value={commandQuery}
        onChange={setCommandQuery}
        memories={memories}
        onNavigate={navigate}
        onSelectMemory={setSelected}
        onClose={() => setCommandOpen(false)}
      />
      <Toast message={notice} onDismiss={() => setNotice("")} />
    </div>
  );
}
