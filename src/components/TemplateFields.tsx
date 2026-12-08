import type { FieldValue, MemoryFields, MemoryTemplate } from "../types";

export const templateFor = (templates: MemoryTemplate[], type: string | undefined) =>
  templates.find((t) => t.type === String(type ?? "").toLowerCase());

/** Drops fields that the template for `type` does not define (used when the type changes). */
export function fitFields(templates: MemoryTemplate[], type: string, fields: MemoryFields | undefined): MemoryFields {
  const template = templateFor(templates, type);
  if (!template || !fields) return {};
  const keys = new Set(template.fields.map((f) => f.key));
  return Object.fromEntries(Object.entries(fields).filter(([k]) => keys.has(k)));
}

/** Removes empty values so the server receives only filled-in fields. */
export function compactFields(fields: MemoryFields): MemoryFields {
  const out: MemoryFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (Array.isArray(value)) {
      const items = value.map((x) => x.trim()).filter(Boolean);
      if (items.length) out[key] = items;
    } else if (value?.trim()) out[key] = value.trim();
  }
  return out;
}

/** Select for a memory's type: plain types plus every template. */
export function TypeSelect({
  templates,
  value,
  onChange,
  label = "TYPE",
}: {
  templates: MemoryTemplate[];
  value: string;
  onChange: (type: string) => void;
  label?: string;
}) {
  const plain = ["memory", "fact", "preference", "event", "goal", "procedure", "observation"];
  const known = new Set([...plain, ...templates.map((t) => t.type)]);
  return (
    <label className="form-field">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <optgroup label="With structured fields">
          {templates.map((t) => (
            <option key={t.type} value={t.type}>
              {t.label}
            </option>
          ))}
        </optgroup>
        <optgroup label="Plain">
          {plain.map((t) => (
            <option key={t} value={t}>
              {t.charAt(0).toUpperCase() + t.slice(1)}
            </option>
          ))}
          {!known.has(value) && <option value={value}>{value}</option>}
        </optgroup>
      </select>
    </label>
  );
}

/** Editable inputs for a template's fields. List fields are edited one item per line. */
export function TemplateFieldsEditor({
  template,
  value,
  onChange,
}: {
  template: MemoryTemplate;
  value: MemoryFields;
  onChange: (fields: MemoryFields) => void;
}) {
  const set = (key: string, next: FieldValue) => onChange({ ...value, [key]: next });
  return (
    <fieldset className="template-fields">
      <legend>{template.label} details</legend>
      {template.fields.map((field) => {
        const current = value[field.key];
        const id = `field-${template.type}-${field.key}`;
        return (
          <label className="form-field" key={field.key} htmlFor={id}>
            {field.label.toUpperCase()}
            {field.kind === "list" ? (
              <textarea
                id={id}
                rows={3}
                value={Array.isArray(current) ? current.join("\n") : (current ?? "")}
                onChange={(e) => set(field.key, e.target.value.split("\n"))}
                placeholder={field.hint ?? "One per line"}
              />
            ) : field.kind === "choice" ? (
              <select
                id={id}
                value={typeof current === "string" ? current : ""}
                onChange={(e) => set(field.key, e.target.value)}
              >
                <option value="">Not set</option>
                {field.options?.map((o) => (
                  <option key={o} value={o}>
                    {o.charAt(0).toUpperCase() + o.slice(1)}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id={id}
                value={typeof current === "string" ? current : ""}
                onChange={(e) => set(field.key, e.target.value)}
                placeholder={field.hint ?? (field.kind === "date" ? "YYYY-MM-DD" : undefined)}
              />
            )}
          </label>
        );
      })}
    </fieldset>
  );
}

/** Read-only display of the filled-in fields. Renders nothing when no field has a value. */
export function TemplateFieldsView({ template, value }: { template: MemoryTemplate; value: MemoryFields | undefined }) {
  const filled = template.fields.filter((f) => {
    const v = value?.[f.key];
    return Array.isArray(v) ? v.length > 0 : Boolean(v);
  });
  if (!filled.length) return null;
  return (
    <dl className="template-view">
      {filled.map((field) => {
        const v = value![field.key];
        return (
          <div key={field.key} className={field.kind === "list" ? "is-list" : ""}>
            <dt>{field.label}</dt>
            <dd>
              {Array.isArray(v) ? (
                <ul>
                  {v.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              ) : (
                v
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
