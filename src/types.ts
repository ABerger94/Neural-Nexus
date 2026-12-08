export type Memory = {
  id: string;
  title: string;
  content: string;
  type: string;
  tags: string[];
  source: string;
  agentId: string;
  status: string;
  updatedAt: string;
  createdAt?: string;
  confidence?: number | null;
  metadata?: Record<string, unknown>;
};
export type GraphNode = { id: string; title: string; type: string; source: string; status?: string };
export type GraphEdge = {
  id: string;
  source: string;
  target: string;
  label: string;
  status: string;
  confidence?: number;
};
export type Graph = { nodes: GraphNode[]; edges: GraphEdge[] };
export type Stats = {
  memories?: number;
  relationships?: number;
  embedded?: number;
  aiConfigured?: boolean;
  agents?: { id: string; memoryCount: number; lastActive?: string }[];
};
export const TYPE_COLORS: Record<string, string> = {
  fact: "#65c9df",
  decision: "#a6a4ff",
  preference: "#c2a0f4",
  event: "#efa17d",
  person: "#e7a5c7",
  project: "#69d8bb",
  goal: "#e8c27d",
  procedure: "#8bc4a8",
  outcome: "#91a9e8",
  observation: "#b0bac9",
  correction: "#e59e9e",
};
export const typeColor = (type: string) => TYPE_COLORS[type?.toLowerCase()] ?? "#8ba1b5";
