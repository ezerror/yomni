import { expect, test } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { LanguageClient } from "../src/client";

test("real TypeScript server returns semantic diagnostics, hover, definition and references", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-real-lsp-"));
  const source = 'const answer: number = "wrong";\nanswer;\n';
  const path = join(root, "index.ts"),
    uri = pathToFileURL(path).href;
  await writeFile(path, source);
  await writeFile(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, target: "ES2022" },
      files: ["index.ts"],
    }),
  );
  const scope = new AbortController();
  const client = new LanguageClient(
    {
      id: "typescript",
      command: process.execPath,
      args: [
        resolve("node_modules/typescript-language-server/lib/cli.mjs"),
        "--stdio",
      ],
      languageId: "typescript",
      extensions: [".ts"],
    },
    root,
    scope.signal,
  );
  try {
    await client.ready;
    client.sync(uri, source);
    const position = { line: 1, character: 2 },
      textDocument = { uri };
    const hover = await client.request(
      "textDocument/hover",
      { textDocument, position },
      scope.signal,
    );
    expect(JSON.stringify(hover)).toContain("answer");
    const definitions = await client.request(
      "textDocument/definition",
      { textDocument, position },
      scope.signal,
    );
    expect(fileURLToPath(definitions[0].uri).toLowerCase()).toBe(
      path.toLowerCase(),
    );
    const references = await client.request(
      "textDocument/references",
      { textDocument, position, context: { includeDeclaration: true } },
      scope.signal,
    );
    expect(references.length).toBeGreaterThanOrEqual(2);
    for (
      let i = 0;
      i < 200 &&
      !(JSON.stringify(client.pushedDiagnostics(uri)) ?? "").includes("2322");
      i++
    )
      await delay(50);
    expect(JSON.stringify(client.pushedDiagnostics(uri))).toContain("2322");
    const corrected = "const answer: number = 42;\nanswer;\n";
    await writeFile(path, corrected);
    client.sync(uri, corrected);
    for (
      let i = 0;
      i < 200 &&
      (!client.pushedDiagnostics(uri) ||
        client.pushedDiagnostics(uri)!.items.length);
      i++
    )
      await delay(50);
    expect(client.pushedDiagnostics(uri)?.items).toEqual([]);
  } finally {
    scope.abort();
    await delay(300);
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
