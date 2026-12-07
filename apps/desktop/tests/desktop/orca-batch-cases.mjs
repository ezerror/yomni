const test = (id, testName, missing) => ({
  id,
  testName,
  migrated: true,
  ...(missing ? { missing } : {}),
});

export const worktreeRemovalBatch = new Map([
  ...[
    [
      145,
      "worktree-removal-squash-merge",
      "ORCA removal handles a squash-merged checkout and makes branch retention explicit",
      "ORCA deletes the squash-merged branch. Yomni retains the branch pending a product decision.",
    ],
    [
      182,
      "worktree-removal-submodule-commit",
      "ORCA removal preserves a clean checkout with a submodule-only commit",
      "Ordinary deletion protects the commit. ORCA's explicit force action has no Yomni equivalent yet.",
    ],
    [
      198,
      "worktree-removal-large-index",
      "ORCA removal refuses a dirty checkout with a gitlink beyond ten MiB of index records",
      "The checkout is protected, but Yomni reports generic changes rather than identifying the checked-out submodule.",
    ],
    [
      222,
      "worktree-removal-malformed-registration",
      "ORCA removal retains files and branch when Git's registration has a malformed backlink",
      "Files and branch stay intact. ORCA also prunes the proven stale registration; Yomni refuses the operation.",
    ],
  ].map(([line, id, name, missing]) => [
    `src/main/git/worktrees/removal/worktree-removal-real-git.test.ts:${line}`,
    [test(id, name, missing)],
  ]),
]);

export const codexTransportCases = new Map([
  [
    "src/main/codex/app-server/codex-app-server-client.test.ts:237",
    [
      test(
        "codex-rpc-split-unicode",
        "decodes a multibyte path across separate JSONL writes",
      ),
    ],
  ],
  [
    "src/main/codex/app-server/codex-app-server-client.test.ts:254",
    [
      test(
        "codex-rpc-hung-child",
        "rejects a hung request at its deadline and closes its child on disposal",
        "In Yomni the request times out and the child terminates on disposal. ORCA terminates its dedicated session immediately at its deadline.",
      ),
    ],
  ],
]);

export const terminalLinkCases = new Map([
  ...[
    [
      68,
      "padded-wrap",
      "opens both rows of a URL hard-wrapped inside TUI padding",
    ],
    [89, "wide-cell", "opens a hard-wrapped URL starting its next row with 界"],
    [
      117,
      "grapheme-cell",
      "opens a hard-wrapped URL starting its next row with 👩‍💻",
    ],
    [
      152,
      "ascii-boundary",
      "does not use the wide-glyph tolerance for an ASCII continuation row",
    ],
    [
      204,
      "adjacent-url",
      "does not append the next row when it begins with another URL",
    ],
    [230, "long-colon", "keeps a full-width continuation ending in a colon"],
    [259, "short-colon", "keeps a short colon-bearing continuation"],
    [
      276,
      "length-prefix",
      "excludes text before the URL from the URL length limit",
    ],
    [
      309,
      "many-rows",
      "opens a URL spanning more than twenty rows from either end",
    ],
    [
      339,
      "many-wide-rows",
      "opens a wide-glyph URL spanning more rows than the ASCII limit implies",
    ],
    [
      373,
      "adjacent-windows-path",
      "does not append a Windows path on the next line",
    ],
    [
      389,
      "embedded-scheme",
      "does not form a URL when the scheme is embedded in a word",
    ],
    [
      405,
      "length-label",
      "keeps a URL under the length limit when its last row also contains a label",
    ],
  ].map(([line, id, name]) => [
    `src/renderer/src/components/terminal-pane/links/http/edge-wrapped-terminal-http-links.test.ts:${line}`,
    [test(`terminal-link-${id}`, name)],
  ]),
  [
    "src/renderer/src/components/terminal-pane/links/http/edge-wrapped-terminal-http-links.test.ts:176",
    [
      ...["Description: 123", "Description:", "HTTP/2:200"].map(
        (label, index) =>
          test(
            `terminal-link-edge-label-${index + 1}`,
            `does not append the next-row label ${label} to a complete URL`,
          ),
      ),
    ],
  ],
]);

export const firstBatch = {
  gitWorktrees: ["src/main/git/", "src/shared/git/", "src/main/workspaces/"],
  terminal: ["src/renderer/src/components/terminal-pane/"],
  codexChat: ["src/main/codex/", "src/renderer/src/components/native-chat/"],
};
