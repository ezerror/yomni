import type { AgentFileChangeData } from "@yomni/ui";
import { AgentFileChange } from "@yomni/ui";
import { diffPageSize, lineDiff, unifiedLineDiff } from "@yomni/ui/line-diff";
import { createInstance } from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { beforeAll, expect, it } from "vitest";
import { ToolCard } from "../ui/features/chat/ToolCard";
import { codexFileChanges } from "../ui/features/chat/codex-file-changes";

const locale = createInstance();
beforeAll(async () => {
  await locale.init({ lng: "en", resources: { en: { translation: {} } } });
});

const call = (input: unknown) => ({
  id: "patch",
  name: "cli.fileChange",
  input,
});
const changes = (data: unknown) => codexFileChanges(call({ changes: data }));
const patch = (line: number, before: string, after: string) =>
  `@@ -${line} +${line} @@\n-${before}\n+${after}\n`;
const update = (path: string, diff: string, move_path?: string) => ({
  path,
  diff,
  kind: { type: "update", move_path },
});

function summary(file: AgentFileChangeData) {
  const diff =
    file.patch === undefined
      ? lineDiff(file.before ?? "", file.after ?? "")
      : unifiedLineDiff(file.patch);
  const rows = diff.rows.flatMap(({ left, right }) => [
    ...(left?.changed ? [`del:${left.text}:${left.line}`] : []),
    ...(right?.changed ? [`add:${right.text}:${right.line}`] : []),
  ]);
  return {
    path: file.movePath ?? file.path,
    oldPath: file.movePath ? file.path : undefined,
    added: diff.added,
    removed: diff.removed,
    rows,
  };
}

function rawCard(paths: string[], raw: string) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={locale}>
      <ToolCard
        call={call({ paths })}
        message={{
          id: "result",
          role: "tool",
          createdAt: "",
          content: raw,
          outcome: "completed",
        }}
        label="Edit files"
        state="done"
        zh={false}
        open
        onToggle={() => {}}
      />
    </I18nextProvider>,
  );
}

it("ORCA Codex patch names all four edited, added, deleted and moved files", () => {
  const files = changes([
    update("C:\\w\\a.txt", patch(1, "Original A", "Updated A")),
    { path: "/w/new.txt", kind: { type: "add" }, diff: "one\r\ntwo\r\n" },
    { path: "/w/old.txt", kind: { type: "delete" }, diff: "gone" },
    update(
      "/w/from.txt",
      patch(2, "x", "y") + "\n\nMoved to: /w/to.txt",
      "/w/to.txt",
    ),
  ]);
  expect(files.map(summary)).toEqual([
    {
      path: "C:\\w\\a.txt",
      added: 1,
      removed: 1,
      rows: ["del:Original A:1", "add:Updated A:1"],
    },
    {
      path: "/w/new.txt",
      added: 2,
      removed: 0,
      rows: ["add:one:1", "add:two:2"],
    },
    { path: "/w/old.txt", added: 0, removed: 1, rows: ["del:gone:1"] },
    {
      path: "/w/to.txt",
      oldPath: "/w/from.txt",
      added: 1,
      removed: 1,
      rows: ["del:x:2", "add:y:2"],
    },
  ]);
  const html = renderToStaticMarkup(
    <AgentFileChange value={{ status: "applied", files }} locale="en" />,
  );
  expect(html.match(/data-file-change-index=/g)).toHaveLength(4);
  expect(html).toContain("/w/from.txt → /w/to.txt");
});

it("ORCA Codex patch keeps the rename destination from keyed history", () => {
  const history = JSON.parse(
    JSON.stringify({
      "/w/from.txt": {
        type: "update",
        unified_diff: patch(1, "x", "y"),
        move_path: "/w/to.txt",
      },
      "/w/b.txt": { type: "update", unified_diff: patch(1, "B", "C") },
    }),
  );
  expect(changes(history).map(summary)).toEqual(
    expect.arrayContaining([
      {
        path: "/w/to.txt",
        oldPath: "/w/from.txt",
        added: 1,
        removed: 1,
        rows: ["del:x:1", "add:y:1"],
      },
      { path: "/w/b.txt", added: 1, removed: 1, rows: ["del:B:1", "add:C:1"] },
    ]),
  );
  const live = {
    path: "/w/from.txt",
    diff: patch(1, "x", "y"),
    kind: { type: "update", movePath: "/w/to.txt" },
  };
  expect(changes([live])[0]?.movePath).toBe("/w/to.txt");
  const collapsed = renderToStaticMarkup(
    <I18nextProvider i18n={locale}>
      <ToolCard
        call={call({ changes: [live] })}
        label="Edit files"
        state="done"
        zh={false}
        open={false}
        onToggle={() => {}}
      />
    </I18nextProvider>,
  );
  expect(collapsed).toContain("to.txt");
  expect(collapsed).not.toContain("from.txt");
});

it("shows aggregate added and removed lines on a collapsed CLI file row", () => {
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={locale}>
      <ToolCard
        call={call({ changes: {
          "edit.ts": { type: "update", unified_diff: patch(1, "old", "new") },
          "add.ts": { type: "add", content: "a\nb\n" },
          "delete.ts": { type: "delete", content: "gone\n" },
        } })}
        label="Edit files"
        state="done"
        zh={false}
        open={false}
        onToggle={() => {}}
      />
    </I18nextProvider>,
  );
  expect(html).toMatch(/yomni-tool-execution-metric[^>]*>\+3 −2<\/span>/);
});

it("ORCA Codex patch does not label files using a diff embedded in a document", () => {
  const raw =
    "Example:\ndiff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n" +
    patch(1, "a", "b");
  const html = rawCard(["/w/doc.md", "/w/b.txt"], raw + patch(1, "C", "D"));
  expect(html).not.toContain("data-file-change-index=");
  expect(html).toContain("diff --git a/src/app.ts b/src/app.ts");
});

it("ORCA Codex patch keeps an equally sized embedded patch as literal text", () => {
  const raw = ["x.ts", "y.ts"]
    .map(
      (path) =>
        `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${patch(1, "old", "new")}`,
    )
    .join("");
  const html = rawCard(["/w/fix.patch", "/w/b.txt"], raw);
  expect(html).not.toContain("data-file-change-index=");
  expect(html).toContain("diff --git a/y.ts b/y.ts");
});

it.each([
  ["tab", "/w/a\tb.txt"],
  ["newline", "/w/a\nb.txt"],
  ["leading space", " /w/a.txt"],
  ["trailing space", "/w/a.txt "],
])("ORCA Codex patch preserves a path containing %s", (_label, path) => {
  const first = patch(1, "A", "B");
  const second = patch(1, "C", "D");
  expect(
    changes([update(path, first), update("/w/b.txt", second)]).map(
      ({ path }) => path,
    ),
  ).toEqual([path, "/w/b.txt"]);
  const raw = rawCard([path, "/w/b.txt"], `${first}\n${second}`);
  expect(raw).not.toContain("data-file-change-index=");
  expect(raw).toContain(first + "\n" + second);
});

it("ORCA Codex patch preserves every file in a large saved patch", () => {
  const text = Array.from(
    { length: 8_000 },
    (_, index) => `added line ${index + 1}\n`,
  ).join("");
  const files = changes([
    { path: "/w/a.txt", kind: { type: "add" }, diff: text },
    update("/w/b.txt", patch(1, "B", "C")),
  ]);
  expect(files.map(({ path }) => path)).toEqual(["/w/a.txt", "/w/b.txt"]);
  const html = renderToStaticMarkup(
    <AgentFileChange
      value={{ status: "applied", files }}
      locale="en"
      paginate
    />,
  );
  expect(html).toContain("1/40");
  expect(html).toContain("/w/b.txt");
  const last = lineDiff("", files[0]?.after ?? "", 1, 8_000 - diffPageSize);
  expect(last.rows.at(-1)?.right?.text).toBe("added line 8000");
});

it("keeps a clipped raw patch as one text result without partial file cards", () => {
  const raw = "--- /w/a.txt\n+++ /w/a.txt\n@@ -0,0 +1,70000 @@\n" + "+中文🛠️xx\n".repeat(70000) +
    "\n--- /w/b.txt\n+++ /w/b.txt\n@@ -1 +1 @@\n-B\n+C\n";
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={locale}>
      <ToolCard
        sessionId="fixture"
        call={call({ paths: ["/w/a.txt", "/w/b.txt"] })}
        message={{ id: "raw", toolCallId: "patch", role: "tool", createdAt: "",
          content: raw.slice(0, 4096), toolOutputLength: raw.length, outcome: "completed" }}
        label="Edit files" state="done" zh={false} open onToggle={() => {}}
      />
    </I18nextProvider>,
  );
  expect(html).toContain("cli-tool-text-result");
  expect(html).not.toContain("data-file-change-index=");
  expect(html).not.toContain("+++ /w/b.txt");
});
