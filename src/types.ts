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
  fields?: MemoryFields;
  topicId?: string | null;
  topicPinned?: boolean;
};
export type FieldValue = string | string[];
export type MemoryFields = Record<string, FieldValue>;
export type TemplateField = {
  key: string;
  label: string;
  kind: "text" | "list" | "date" | "choice";
  hint?: string;
  options?: string[];
};
export type MemoryTemplate = { type: string; label: string; description: string; fields: TemplateField[] };
export type Topic = {
  id: string;
  name: string;
  description: string | null;
  color: string;
  keywords: string[];
  nameLocked: boolean;
  method: string;
  memoryCount: number;
  pinnedCount: number;
  updatedAt: string;
};
export type GraphNode = {
  id: string;
  title: string;
  type: string;
  source: string;
  status?: string;
  topicId?: string | null;
};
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
  recipe: "#d4b483",
};
export const typeColor = (type: string) => TYPE_COLORS[type?.toLowerCase()] ?? "#8ba1b5";
