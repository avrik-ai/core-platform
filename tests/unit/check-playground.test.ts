// @vitest-environment node

import { afterAll, describe, expect, it } from "vitest";

import { scanPlayground, scanSource } from "../../scripts/check-playground.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tree(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "check-playground-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe("scanSource", () => {
  it.each([
    ["a use server directive", `"use server";\nexport async function a() {}`],
    ["an inline use server directive", `async function a() {\n  "use server";\n}`],
    ["the server entry point", `import { x } from "@avrik-ai/core-platform/server";`],
    ["the db entry point", `import { x } from "@avrik-ai/core-platform/db";`],
    ["pg", `import { Client } from "pg";`],
    ["postgres", `import sql from "postgres";`],
    ["mysql2", `const m = await import("mysql2");`],
    ["drizzle", `import { drizzle } from "drizzle-orm/node-postgres";`],
    ["fetch to a remote URL", `await fetch("https://api.example.com/users");`],
    ["XMLHttpRequest to a remote URL", `xhr.open("GET", "https://api.example.com/users");\nnew XMLHttpRequest();`],
    ["fetch to a relative API address", `await fetch("/api/core-platform/v1/notes");`],
    ["fetch to a relative API template", "await fetch(`/api/notes/${id}`);"],
  ])("fails on %s", (_name, source) => {
    expect(scanSource(source)).not.toEqual([]);
  });

  it.each([
    ["the ui entry point", `import { Button } from "@avrik-ai/core-platform/ui";`],
    ["fetch to localhost", `await fetch("http://localhost:3000/x");`],
    ["fetch to a relative path", `await fetch("/brand/logo.svg");`],
    ["the words in prose", `const note = "use server actions never";`],
  ])("allows %s", (_name, source) => {
    expect(scanSource(source)).toEqual([]);
  });
});

describe("scanPlayground", () => {
  it("passes a clean tree", () => {
    expect(scanPlayground(tree({ "app/page.tsx": "export default function P() {}" }))).toEqual([]);
  });

  it.each(["route.ts", "route.js", "route.tsx"])("fails on a %s file", (file) => {
    expect(scanPlayground(tree({ [`app/api/x/${file}`]: "export function GET() {}" }))).not.toEqual([]);
  });

  it("fails if pages/api exists at the root", () => {
    expect(scanPlayground(tree({ "app/page.tsx": "", "pages/api/x.ts": "" }))).not.toEqual([]);
  });

  it("fails on a forbidden import in a nested file", () => {
    expect(scanPlayground(tree({ "app/(shell)/a/b.tsx": `import "pg";` }))).not.toEqual([]);
  });

  describe("files under examples/ that the playground imports (feature 007, T077)", () => {
    const page = `import { NotesTable } from "../../../examples/modules/notes/views/notes-table";\nexport default function P() {}`;

    it("passes a mock-safe view, followed through its own imports", () => {
      const root = tree({
        "app/(shell)/console/page.tsx": page,
        "examples/modules/notes/views/notes-table.tsx": `import { Button } from "@avrik-ai/core-platform/ui";\nimport { x } from "./parts";`,
        "examples/modules/notes/views/parts.ts": "export const x = 1;",
      });
      expect(scanPlayground(root)).toEqual([]);
    });

    it.each([
      ["the server entry point", `import { createConsole } from "@avrik-ai/core-platform/server";`],
      ["pg", `import { Pool } from "pg";`],
      ["drizzle-orm", `import { eq } from "drizzle-orm";`],
      ["a use server directive", `"use server";\nexport async function save() {}`],
      ["a relative API fetch", `export const load = () => fetch("/api/core-platform/v1/notes");`],
    ])("reports %s in an imported example file", (_name, source) => {
      const root = tree({
        "app/(shell)/console/page.tsx": page,
        "examples/modules/notes/views/notes-table.tsx": source,
      });
      expect(scanPlayground(root)).toEqual([
        expect.objectContaining({ file: join("examples", "modules", "notes", "views", "notes-table.tsx") }),
      ]);
    });

    it("reports a problem two imports away, and ignores example files the playground doesn't import", () => {
      const root = tree({
        "app/(shell)/console/page.tsx": page,
        "examples/modules/notes/views/notes-table.tsx": `import { x } from "./parts.ts";`,
        "examples/modules/notes/views/parts.ts": `import "pg";`,
        "examples/modules/notes/db/client.ts": `import { Pool } from "pg";`,
      });
      expect(scanPlayground(root).map((finding) => finding.file)).toEqual([
        join("examples", "modules", "notes", "views", "parts.ts"),
      ]);
    });
  });
});
