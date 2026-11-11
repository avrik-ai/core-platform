/**
 * The generic module settings form's fields (005 research R9), from the JSON Schema the server derives from a module's
 * Zod schema. Flat shapes only: text, numbers, switches, choices and lists of text. Anything else needs the module's
 * own tab component; the server validates either way.
 */
export type SettingsField =
  | { key: string; label: string; kind: "text"; required: boolean; maxLength?: number }
  | { key: string; label: string; kind: "number"; required: boolean; min?: number; max?: number; step: "1" | "any" }
  | { key: string; label: string; kind: "boolean"; required: boolean }
  | { key: string; label: string; kind: "select"; required: boolean; options: string[] }
  | { key: string; label: string; kind: "list"; required: boolean };

type Schema = {
  type?: string;
  description?: string;
  enum?: unknown[];
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
};

export function settingsFields(jsonSchema: unknown): { fields: SettingsField[]; unsupported: string[] } {
  const schema = jsonSchema as Schema | null;
  if (!schema || schema.type !== "object" || !schema.properties) return { fields: [], unsupported: [] };
  const required = new Set(schema.required ?? []);
  const fields: SettingsField[] = [];
  const unsupported: string[] = [];
  for (const [key, property] of Object.entries(schema.properties)) {
    const base = { key, label: property.description ?? key, required: required.has(key) };
    if (Array.isArray(property.enum) && property.enum.every((value) => typeof value === "string")) {
      fields.push({ ...base, kind: "select", options: property.enum as string[] });
    } else if (property.type === "string") {
      fields.push({
        ...base,
        kind: "text",
        ...(property.maxLength !== undefined ? { maxLength: property.maxLength } : {}),
      });
    } else if (property.type === "number" || property.type === "integer") {
      fields.push({
        ...base,
        kind: "number",
        ...(property.minimum !== undefined ? { min: property.minimum } : {}),
        ...(property.maximum !== undefined ? { max: property.maximum } : {}),
        step: property.type === "integer" ? "1" : "any",
      });
    } else if (property.type === "boolean") {
      fields.push({ ...base, kind: "boolean" });
    } else if (property.type === "array" && property.items?.type === "string") {
      fields.push({ ...base, kind: "list" });
    } else {
      unsupported.push(key);
    }
  }
  return { fields, unsupported };
}
