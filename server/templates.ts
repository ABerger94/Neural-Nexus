// Structured templates for memory types. A memory whose `type` matches a template can carry
// `fields` with the template's keys; other memory types carry no fields.

export type FieldKind = "text" | "list" | "date" | "choice";
export type TemplateField = {
  key: string;
  label: string;
  kind: FieldKind;
  hint?: string;
  options?: string[];
};
export type MemoryTemplate = { type: string; label: string; description: string; fields: TemplateField[] };
export type FieldValue = string | string[];
export type MemoryFields = Record<string, FieldValue>;

export const MEMORY_TEMPLATES: MemoryTemplate[] = [
  {
    type: "person",
    label: "Person",
    description: "Someone you know: who they are and how you're connected.",
    fields: [
      { key: "role", label: "Role", kind: "text", hint: "Job title or what they do" },
      { key: "organization", label: "Organization", kind: "text" },
      { key: "relationship", label: "Relationship", kind: "text", hint: "Friend, colleague, client…" },
      { key: "howWeMet", label: "How we met", kind: "text" },
      { key: "birthday", label: "Birthday", kind: "date", hint: "YYYY-MM-DD, or --MM-DD without year" },
      { key: "contact", label: "Contact", kind: "text", hint: "Email, phone or handle" },
    ],
  },
  {
    type: "decision",
    label: "Decision",
    description: "A choice that was made, the alternatives, and why.",
    fields: [
      { key: "options", label: "Options considered", kind: "list" },
      { key: "choice", label: "Choice", kind: "text" },
      { key: "reasoning", label: "Reasoning", kind: "text" },
      { key: "decidedOn", label: "Decided on", kind: "date", hint: "YYYY-MM-DD" },
      { key: "status", label: "Status", kind: "choice", options: ["proposed", "decided", "revisited", "reversed"] },
    ],
  },
  {
    type: "recipe",
    label: "Recipe",
    description: "Something to cook: ingredients and method.",
    fields: [
      { key: "ingredients", label: "Ingredients", kind: "list", hint: "One per line" },
      { key: "steps", label: "Steps", kind: "list", hint: "One per line" },
      { key: "servings", label: "Servings", kind: "text" },
      { key: "prepTime", label: "Prep time", kind: "text" },
      { key: "cookTime", label: "Cook time", kind: "text" },
    ],
  },
  {
    type: "project",
    label: "Project",
    description: "A piece of ongoing work with a goal and a status.",
    fields: [
      { key: "goal", label: "Goal", kind: "text" },
      { key: "status", label: "Status", kind: "choice", options: ["planned", "active", "paused", "done", "cancelled"] },
      { key: "deadline", label: "Deadline", kind: "date", hint: "YYYY-MM-DD" },
      { key: "stakeholders", label: "Stakeholders", kind: "list" },
    ],
  },
];

const byType = new Map(MEMORY_TEMPLATES.map((t) => [t.type, t]));
export const templateFor = (type: string | undefined | null) => byType.get(String(type ?? "").toLowerCase());

const MAX_TEXT = 2000,
  MAX_ITEMS = 100,
  MAX_ITEM = 500;
// Full date, year-month, year, or month-day without a year (ISO 8601 "--MM-DD").
const DATE_PATTERN = /^(\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?|--(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01]))$/;

function cleanValue(field: TemplateField, raw: unknown): { value?: FieldValue; error?: string } {
  if (raw === null || raw === undefined) return {};
  if (field.kind === "list") {
    const items = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split("\n") : null;
    if (!items) return { error: `${field.key} must be a list of strings` };
    const cleaned = items.map((x) => String(x).trim()).filter(Boolean);
    if (cleaned.length > MAX_ITEMS) return { error: `${field.key} has more than ${MAX_ITEMS} items` };
    if (cleaned.some((x) => x.length > MAX_ITEM))
      return { error: `${field.key} items must be at most ${MAX_ITEM} characters` };
    return cleaned.length ? { value: cleaned } : {};
  }
  if (typeof raw !== "string" && typeof raw !== "number") return { error: `${field.key} must be a string` };
  const text = String(raw).trim();
  if (!text) return {};
  if (text.length > MAX_TEXT) return { error: `${field.key} must be at most ${MAX_TEXT} characters` };
  if (field.kind === "date" && !DATE_PATTERN.test(text))
    return { error: `${field.key} must be a date like 2024-05-17, 2024-05, 2024 or --05-17` };
  if (field.kind === "choice") {
    const choice = text.toLowerCase();
    if (!field.options?.includes(choice)) return { error: `${field.key} must be one of: ${field.options?.join(", ")}` };
    return { value: choice };
  }
  return { value: text };
}

/**
 * Validates fields against the template for `type`.
 * strict: any unknown key or invalid value is reported as an error (use for API input).
 * lenient: unknown keys and invalid values are dropped (use for AI output and carried-over data).
 */
export function normalizeFields(
  type: string,
  raw: unknown,
  mode: "strict" | "lenient",
): { fields: MemoryFields; errors: string[] } {
  const errors: string[] = [];
  const fields: MemoryFields = {};
  if (raw === null || raw === undefined) return { fields, errors };
  if (typeof raw !== "object" || Array.isArray(raw)) return { fields, errors: ["fields must be an object"] };
  const entries = Object.entries(raw as Record<string, unknown>);
  const template = templateFor(type);
  if (!template) {
    const nonEmpty = entries.filter(
      ([, v]) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length),
    );
    if (nonEmpty.length && mode === "strict")
      errors.push(`Memory type "${type}" has no template, so it cannot have fields`);
    return { fields, errors: mode === "strict" ? errors : [] };
  }
  const known = new Map(template.fields.map((f) => [f.key, f]));
  for (const [key, value] of entries) {
    const field = known.get(key);
    if (!field) {
      if (mode === "strict") errors.push(`Unknown field "${key}" for type "${template.type}"`);
      continue;
    }
    const result = cleanValue(field, value);
    if (result.error) {
      if (mode === "strict") errors.push(result.error);
      continue;
    }
    if (result.value !== undefined) fields[key] = result.value;
  }
  return { fields, errors: mode === "strict" ? errors : [] };
}

/** Field values flattened to plain text, for search indexing and embeddings. */
export function fieldsText(type: string, fields: MemoryFields): string {
  const template = templateFor(type);
  if (!template) return "";
  return template.fields
    .filter((f) => fields[f.key] !== undefined)
    .map((f) => {
      const v = fields[f.key];
      return `${f.label}: ${Array.isArray(v) ? v.join("; ") : v}`;
    })
    .join("\n");
}

/** Template descriptions for the extraction prompt. */
export function templatePromptText(): string {
  return MEMORY_TEMPLATES.map(
    (t) =>
      `${t.type}: ${t.fields
        .map(
          (f) =>
            `${f.key} (${f.kind === "list" ? "array of strings" : f.kind === "choice" ? `one of ${f.options?.join("|")}` : f.kind === "date" ? "date YYYY-MM-DD, YYYY-MM, YYYY or --MM-DD" : "string"})`,
        )
        .join(", ")}`,
  ).join("\n");
}
