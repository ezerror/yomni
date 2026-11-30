import assert from "node:assert/strict";
import { test } from "node:test";
import { selectionDraft } from "../ui/editor/selection-draft.ts";

test("quotes exact selected text with a project-relative line reference", () => {
  assert.equal(
    selectionDraft("docs\\[Example (#1)].md", {
      start: { line: 2, character: 3 },
      end: { line: 4, character: 0 },
      text: "excerpt\r\n  ```\r\n",
    }),
    "docs/[Example (#1)].md:3-4\n\n````\nexcerpt\r\n  ```\r\n````",
  );
});

test("quotes partial lines and avoids empty draft edits", () => {
  const point = { line: 0, character: 1 };
  assert.equal(
    selectionDraft("notes.txt", { start: point, end: point, text: " " }),
    undefined,
  );
  assert.equal(
    selectionDraft("notes.txt", {
      start: point,
      end: { line: 0, character: 4 },
      text: "  x",
    }),
    "notes.txt:1\n\n```\n  x\n```",
  );
});
