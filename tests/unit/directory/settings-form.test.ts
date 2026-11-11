// @vitest-environment node
/**
 * The generic module settings form (005 task T047, research R9): fields from a module's Zod schema through its JSON
 * Schema, labels from .describe(), and a clear fallback for shapes the form can't show.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { settingsFields } from "../../../src/platform/directory/settings-fields.ts";

const schemaOf = (schema: z.ZodObject) => z.toJSONSchema(schema, { unrepresentable: "any" });

describe("settingsFields", () => {
  it("maps strings, numbers, integers, booleans, enums and string lists", () => {
    const result = settingsFields(
      schemaOf(
        z.object({
          title: z.string().max(80).describe("Title"),
          ratio: z.number().min(0).max(1),
          count: z.number().int().min(1).max(10).describe("How many"),
          enabled: z.boolean().describe("Turned on"),
          region: z.enum(["eu", "us"]).describe("Region"),
          tags: z.array(z.string()).describe("Tags"),
          note: z.string().optional(),
        }),
      ),
    );
    expect(result.unsupported).toEqual([]);
    expect(result.fields).toEqual([
      { key: "title", label: "Title", kind: "text", required: true, maxLength: 80 },
      { key: "ratio", label: "ratio", kind: "number", required: true, min: 0, max: 1, step: "any" },
      { key: "count", label: "How many", kind: "number", required: true, min: 1, max: 10, step: "1" },
      { key: "enabled", label: "Turned on", kind: "boolean", required: true },
      { key: "region", label: "Region", kind: "select", required: true, options: ["eu", "us"] },
      { key: "tags", label: "Tags", kind: "list", required: true },
      { key: "note", label: "note", kind: "text", required: false },
    ]);
  });

  it("lists the fields it can't show, so the module provides its own tab", () => {
    const result = settingsFields(schemaOf(z.object({ nested: z.object({ a: z.string() }), ok: z.boolean() })));
    expect(result.unsupported).toEqual(["nested"]);
    expect(result.fields.map((field) => field.key)).toEqual(["ok"]);
  });

  it("returns nothing for something that isn't an object schema", () => {
    expect(settingsFields({ type: "string" })).toEqual({ fields: [], unsupported: [] });
    expect(settingsFields(null)).toEqual({ fields: [], unsupported: [] });
  });
});
