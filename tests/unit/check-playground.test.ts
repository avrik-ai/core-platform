// @vitest-environment node

import { describe, expect, it } from "vitest";

import { scanPlayground, scanSource } from "../../scripts/check-playground.ts";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

function tree(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "check-playground-"));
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
    ["the server entry point", `import { x } from "@avrik/core-platform/server";`],
    ["the db entry point", `import { x } from "@avrik/core-platform/db";`],
    ["pg", `import { Client } from "pg";`],
    ["postgres", `import sql from "postgres";`],
    ["mysql2", `const m = await import("mysql2");`],
    ["drizzle", `import { drizzle } from "drizzle-orm/node-postgres";`],
    ["fetch to a remote URL", `await fetch("https://api.example.com/users");`],
    ["XMLHttpRequest to a remote URL", `xhr.open("GET", "https://api.example.com/users");\nnew XMLHttpRequest();`],
  ])("fails on %s", (_name, source) => {
    expect(scanSource(source)).not.toEqual([]);
  });

  it.each([
    ["the ui entry point", `import { Button } from "@avrik/core-platform/ui";`],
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
});
