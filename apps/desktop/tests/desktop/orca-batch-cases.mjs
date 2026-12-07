const test = (id, testName, missing) => ({
  id,
  testName,
  migrated: true,
  ...(missing ? { missing } : {}),
});

const remoteErrorSource = "src/shared/git/remotes/git-remote-error.test.ts";
export const gitRemoteErrorCases = new Map([
  ...[
    [15, 20, "redacts URL user-info example"],
    [45, 2, "redacts ANSI-bearing stale lease URL example"],
    [73, 2, "ignores unrelated stale info example"],
    [122, 2, "redacts submodule push failure example"],
  ].map(([line, count, label]) => [
    `${remoteErrorSource}:${line}`,
    Array.from({ length: count }, (_, index) =>
      test(`git-remote-${line}-${index + 1}`, `ORCA Git ${label} ${index + 1}`),
    ),
  ]),
  ...[
    [66, "requires the stale lease rejection on one line"],
    [83, "keeps redacted local pre-push hook diagnostics"],
    [105, "leaves a remote pre-receive rejection classified as remote"],
    [133, "propagates a fatal ambiguous ref unrelated to the upstream"],
    [
      149,
      "checks a divergent pull with a known upstream",
      "ORCA can retry an implicit pull using merge. Project Actions explicitly requests fast-forward only.",
    ],
    [164, "respects an explicit fast-forward-only pull"],
    [174, "does not retry a pull after an unrelated failure"],
  ].map(([line, title, missing]) => [
    `${remoteErrorSource}:${line}`,
    [test(`git-remote-${line}`, `ORCA Git ${title}`, missing)],
  ]),
]);

const gitProcessBytesSource =
  "src/main/git/command-runner/process-capture/exec-file-capture-bytes.test.ts";
export const gitProcessBytesCases = new Map(
  [
    [21, "preserves arbitrary bytes on both streams"],
    [30, "preserves bytes and the nonzero exit status"],
    [
      39,
      "rejects overflow and retains the clipped stdout bytes",
      "Node returns the clipped overflowing stream. ORCA also guarantees both clipped streams and the Git exit code.",
    ],
    [54, "strips a WSL process-group marker"],
  ].map(([line, title, missing]) => [
    `${gitProcessBytesSource}:${line}`,
    [test(`git-process-bytes-${line}`, `ORCA Git process ${title}`, missing)],
  ]),
);

const savedCloneSource =
  "src/main/git/repositories/cloning/saved-clone-target.test.ts";
const requiresReuse =
  "ORCA reuses this verified checkout. Yomni preserves it and asks for an unused destination.";
export const savedCloneCases = new Map(
  [
    [
      61,
      "checks a finished clone of the same repo spelled differently",
      requiresReuse,
    ],
    [66, "checks a finished empty clone with an unborn HEAD", requiresReuse],
    [71, "refuses an unborn clone without tracking metadata left during fetch"],
    [
      77,
      "checks the exact unborn branch and its similar tracking key",
      requiresReuse,
    ],
    [
      89,
      "refuses an empty clone with duplicate origins or incomplete tracking",
    ],
    [101, "checks a finished clone with a detached HEAD", requiresReuse],
    [108, "does not reuse a folder nested inside an empty clone"],
    [
      114,
      "refuses a finished clone of a different URL with the same folder name",
    ],
    [
      119,
      "checks preflight for a missing target with a credential-bearing recorded origin",
      "An existing checkout is refused without leaking its origin. A missing directory reaches Git preflight without comparing saved remote identity.",
    ],
    [133, "refuses a finished clone from another local path"],
    [
      138,
      "refuses a checkout interrupted before cloning completed",
      "The checkout is protected. ORCA also distinguishes interrupted checkouts with a previously saved identity.",
    ],
    [149, "does not reuse a clone with another URL listed as well"],
    [
      155,
      "checks preflight for a missing fork with a matching upstream",
      "An existing fork is protected. A missing directory reaches Git preflight without distinguishing a saved fork from its upstream.",
    ],
    [167, "does not reuse a folder inside a clone of the requested URL"],
  ].map(([line, title, missing]) => [
    `${savedCloneSource}:${line}`,
    [test(`git-saved-clone-${line}`, title, missing)],
  ]),
);

const removalSafetySource =
  "src/main/workspaces/removal/worktree-removal-safety.test.ts";
export const orphanRemovalCases = new Map([
  ...[
    [207, "standalone .git directory"],
    [223, "gitdir outside the owner"],
    [240, ".git copied from another checkout"],
    [322, "missing Git admin backlink"],
    [351, "separate gitdir beside the owner"],
    [366, "separate gitdir under worktrees"],
  ].map(([line, layout]) => [
    `${removalSafetySource}:${line}`,
    [
      test(
        `worktree-removal-invalid-layout-${line}`,
        `ORCA removal protects a replacement with ${layout}`,
      ),
    ],
  ]),
  [
    `${removalSafetySource}:126`,
    [
      test(
        "worktree-removal-reciprocal-registration",
        "ORCA removal checks a reciprocal Git registration without a Yomni owner record",
        "ORCA can accept reciprocal Git metadata for an orphan. Yomni preserves a checkout it does not own.",
      ),
    ],
  ],
]);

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
  terminal: [
    "src/renderer/src/components/terminal-pane/",
    "src/shared/terminal/",
  ],
  codexChat: ["src/main/codex/", "src/renderer/src/components/native-chat/"],
  cliTransport: ["src/main/acp/transport/", "src/main/daemon/transport/framing/"],
};

const partialEscapeSource =
  "src/shared/terminal/protocol/escape/terminal-partial-escape-tail.test.ts";
export const terminalEscapeCases = new Map([
  [
    `${partialEscapeSource}:10`,
    ["\x1b]0;title", "\x1bPqpayload"].map((prefix, index) =>
      test(
        `terminal-escape-string-ending-${index + 1}`,
        `retains only the pending ESC after a string ends: ${JSON.stringify(prefix)}`,
      ),
    ),
  ],
  ...[
    [30, "replace-csi", "treats a fresh ESC as aborting a pending CSI"],
    [
      35,
      "abort-control",
      "treats CAN/SUB as aborting an in-progress escape back to ground",
    ],
    [
      47,
      "abort-string",
      "aborts to ground on CAN/SUB inside a string sequence",
    ],
    [
      57,
      "replace-in-string",
      "starts the new sequence at the second ESC inside OSC/DCS",
    ],
  ].map(([line, id, name]) => [
    `${partialEscapeSource}:${line}`,
    [test(`terminal-escape-${id}`, name)],
  ]),
  [
    `${partialEscapeSource}:69`,
    ["\x1b]52;c;", "\x1bPq", "\x1b_G", "\x1b["].map((prefix, index) =>
      test(
        `terminal-escape-bounded-prefix-${index + 1}`,
        `carries ${JSON.stringify(prefix)} as a bounded inert prefix until it ends`,
      ),
    ),
  ],
]);

const terminalStreamSource =
  "src/renderer/src/components/terminal-pane/pty-transport/delivery/terminal-stream-position.test.ts";
export const terminalStreamCases = new Map(
  [
    [
      22,
      "writes a fresh stream and its exact continuations, split escapes included",
    ],
    [29, "skips a delivery that resumes inside an escape after lost bytes"],
    [
      39,
      "re-arms an escape the replay omitted for a chunk cut at its seq (#33766)",
    ],
    [
      48,
      "leaves a cut as it is when the replay re-armed a tail or did not say",
    ],
    [
      58,
      "treats bytes after its own reset as a gap, even at the same position",
    ],
    [
      65,
      "starts another PTY fresh, grounding any escape the previous one left open",
    ],
    [75, "forgets the position when the stream's seq domain ends"],
    [
      85,
      "releases deliveries with an unknown start after a bounded wait, never known mid-escape ones",
    ],
    [103, "locates a fresh stream only at its first byte or a proven boundary"],
    [
      113,
      "only trusts an overlap with bytes xterm parsed while it is exactly on the stream",
    ],
    [121, "writes streams without a char-sequence domain as before"],
    [133, "treats an unlocated renderer cut as following lost bytes"],
    [147, "locates a whole delivery with main boundary flags"],
    [157, "treats a suffix as starting at an unknown boundary"],
    [166, "reports the escape a cut leaves open where its state is known"],
    [180, "never fabricates a position for a suffix of a transformed chunk"],
    [191, "cannot locate frame-counted or unsequenced streams"],
    [202, "drops the position of a transformed chunk instead of guessing it"],
  ].map(([line, name]) => [
    terminalStreamSource + ":" + line,
    [test("terminal-stream-position-" + line, name)],
  ]),
);
