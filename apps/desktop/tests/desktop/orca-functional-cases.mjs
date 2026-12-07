import { imeCases } from "./orca-terminal-ime.mjs";
import {
  codexTransportCases,
  gitProcessBytesCases,
  gitRemoteErrorCases,
  orphanRemovalCases,
  savedCloneCases,
  terminalEscapeCases,
  terminalLinkCases,
  terminalStreamCases,
  worktreeRemovalBatch,
} from "./orca-batch-cases.mjs";

export const sourceCommit = "095b7fda52205d11ed7fe34f56f5fb04b26b0511";

const golden = "tests/e2e/golden-journeys";
const desktopCases = [
  ["agent-tui-launch", 18, [{ id: "agent-multiline", migrated: true }]],
  ["file-open-edit-save", 14, [{ id: "file-open-edit-save", migrated: true }]],
  [
    "fresh-profile-terminal",
    31,
    [
      {
        id: "fresh-profile-terminal",
        migrated: true,
        decision: "home-terminal-without-project",
      },
    ],
  ],
  [
    "posix-profile-index-fsync",
    9,
    [{ id: "posix-profile-index-fsync", platform: "posix" }],
  ],
  [
    "shell-after-agent-exit",
    29,
    [{ id: "shell-after-agent-exit", migrated: true }],
  ],
  ["shell-command", 20, [{ id: "seeded-shell-command", migrated: true }]],
  [
    "source-control-commit",
    18,
    [
      {
        id: "source-control-commit",
        migrated: true,
        decision: "source-control-stage-file",
      },
    ],
  ],
  [
    "source-control-open-diff",
    16,
    [{ id: "source-control-open-diff", migrated: true }],
  ],
  [
    "tab-bar-agent-launch",
    46,
    ["powershell", "cmd", "git-bash"].map((shell) => ({
      id: `tab-bar-agent-launch-${shell}`,
      platform: "win32",
      migrated: true,
      decision: "default-shell-and-agent-launch",
    })),
  ],
  [
    "tab-bar-agent-launch",
    58,
    [
      {
        id: "tab-bar-agent-launch-wsl",
        platform: "win32",
        prerequisite: "WSL distro",
      },
    ],
  ],
  [
    "worktree-create-switch",
    32,
    [
      {
        id: "worktree-create-switch",
        migrated: true,
        decision: "worktree-identity-and-navigation",
      },
    ],
  ],
].map(([name, line, variants]) => [
  `${golden}/golden-${name}.spec.ts:${line}`,
  variants,
]);

for (const [layout, line] of [
  ["narrow", 179],
  ["widens", 189],
]) {
  const variants = ["save", "cancel", "escape"].map((action) => ({
    id: `quick-command-focus-${layout}-${action}`,
  }));
  desktopCases.push([
    `tests/e2e/layout/window-tabs/pane-actions-quick-command-focus.spec.ts:${line}`,
    variants,
  ]);
}
for (const [state, line] of [
  ["active", 28],
  ["sleeping", 33],
]) {
  desktopCases.push([
    `tests/e2e/workspaces/sidebar/card-title-rename.spec.ts:${line}`,
    [{ id: `card-title-rename-${state}` }],
  ]);
}

desktopCases.push([
  "src/renderer/src/components/terminal-pane/input/paste/terminal-bracketed-paste.test.ts:23",
  [{ id: "agent-clipboard-multiline", platform: "win32", migrated: true }],
]);

desktopCases.push([
  "src/renderer/src/components/terminal-pane/links/http/edge-wrapped-terminal-http-links.test.ts:68",
  [{ id: "terminal-link-padded-wrap-desktop", migrated: true }],
]);
desktopCases.push([
  "src/renderer/src/components/terminal-pane/pty-transport/delivery/terminal-stream-position.test.ts:22",
  [{ id: "terminal-stream-split-escape-desktop", migrated: true }],
]);

desktopCases.push(
  ...imeCases.map(({ line, id }) => [
    `src/renderer/src/components/terminal-pane/input/ime/terminal-ime-xterm-composition-deduplication.test.ts:${line}`,
    [{ id, migrated: true }],
  ]),
);

export const desktopCasesBySource = new Map(desktopCases);

export const worktreeCasesBySource = new Map([
  ...orphanRemovalCases,
  ...worktreeRemovalBatch,
  ...[
    [
      7,
      "ORCA worktree title accepts non-ASCII titles",
      "Yomni preserves spaces in titles. ORCA replaces them with hyphens in the directory name.",
    ],
    [
      14,
      "ORCA worktree title keeps vowel signs and viramas",
      "Yomni preserves spaces in titles. ORCA replaces them with hyphens in the directory name.",
    ],
    [
      19,
      "ORCA worktree title composes decomposed titles",
      "Yomni normalizes titles and preserves word boundaries. ORCA uses a hyphenated directory name.",
    ],
    [
      25,
      "ORCA worktree title rejects an overlong run of combining marks",
      "Yomni enforces its title length limit. ORCA shortens the long mark run in the directory name.",
    ],
    [
      29,
      "ORCA worktree title preserves variation selectors and combining marks",
      "Yomni preserves visible character sequences in titles. ORCA substitutes hyphens when deriving its directory name.",
    ],
    [
      36,
      "preserves repository paths with trailing Unicode whitespace and stores visible worktree titles",
    ],
  ].map(([line, testName, missing]) => [
    `src/main/ipc/worktrees/paths/worktree-logic.test.ts:${line}`,
    [
      {
        id: `worktree-title-${line}`,
        testName,
        migrated: true,
        ...(missing ? { missing } : {}),
      },
    ],
  ]),
  ...[
    [8, "rejects drive-qualified entries"],
    [17, "rejects empty and parent entries"],
    [28, "rejects a drive designator after a dot segment"],
  ].map(([line, title]) => [
    `src/main/git/worktrees/content-paths/worktree-symlink-detection.test.ts:${line}`,
    [
      {
        id: `worktree-sparse-path-${line}`,
        testName: `ORCA sparse worktree ${title}`,
        migrated: true,
      },
    ],
  ]),
  [
    "src/main/git/worktrees/creation/git-dir-branch-state.test.ts:54",
    [
      {
        id: "worktree-preserves-unicode-ref",
        testName: "ORCA worktree refs preserve a trailing no-break space",
        migrated: true,
      },
    ],
  ],
  [
    "src/main/git/worktrees/catalog/created-worktree-path-identity.test.ts:33",
    [false, true].map((relative) => ({
      id: `created-worktree-path-${relative ? "relative" : "absolute"}`,
      testName: `matches the Git registration after using a case-aliased root (useRelativePaths=${relative})`,
      migrated: true,
    })),
  ],
  ...[
    [
      79,
      "worktree-removal-checkout-replaced",
      "refuses a replaced checkout (queued=false)",
    ],
    [
      92,
      "worktree-removal-queued-replacement",
      "refuses a replaced checkout (queued=true)",
    ],
    [
      121,
      "worktree-removal-empty-commit",
      "preserves unique commits with no net file changes (reverted=false)",
    ],
    [
      133,
      "worktree-removal-reverted-commit",
      "preserves unique commits with no net file changes (reverted=true)",
    ],
  ].map(([line, id, name]) => [
    `src/main/git/worktrees/removal/worktree-removal-real-git.test.ts:${line}`,
    [{ id, testName: `ORCA removal ${name}`, migrated: true }],
  ]),
  ...[
    [92, "worktree-removal-sibling-path", false],
    [107, "worktree-removal-nested-path", true],
  ].map(([line, id, nested]) => [
    `src/main/workspaces/removal/worktree-removal-safety.test.ts:${line}`,
    [
      {
        id,
        testName: `ORCA removal distinguishes nested worktrees from sibling paths (nested=${nested})`,
        migrated: true,
      },
    ],
  ]),
]);

export const gitReviewCasesBySource = new Map([
  ...[
    [
      14,
      "git-name-status-literal-paths",
      "keeps literal filenames and rename/copy pairs in name-status output",
    ],
    [
      29,
      "git-raw-diff-path-delimiters",
      "associates raw statistics without breaking path delimiters",
    ],
    [
      47,
      "git-raw-diff-truncation",
      "rejects malformed or truncated raw records",
    ],
    [
      54,
      "git-review-revision-comparison",
      "reads root, commit and branch comparisons from real Git",
    ],
  ].map(([line, id, name]) => [
    `src/shared/git/diff/git-change-list.test.ts:${line}`,
    [{ id, testName: `ORCA Git change list ${name}`, migrated: true }],
  ]),
  [
    "src/main/git/source-control/input-stamps/worktree-diff-stamp.test.ts:12",
    [
      {
        id: "git-review-same-size-rewrite",
        testName:
          "ORCA Git change list re-reads a same-size rewrite with its mtime preserved",
        migrated: true,
      },
    ],
  ],
]);

export const terminalInputCasesBySource = new Map(
  [
    [
      34,
      "terminal-paste-partial-mode-before-interrupt",
      "ignores a partial mode announcement from before Ctrl+C",
    ],
    [
      49,
      "terminal-paste-compound-mode-after-interrupt",
      "resumes framing after a split compound mode announcement",
    ],
  ].map(([line, id, name]) => [
    `src/renderer/src/components/terminal-pane/input/paste/terminal-bracketed-paste.test.ts:${line}`,
    [{ id, testName: `ORCA terminal paste ${name}`, migrated: true }],
  ]),
);

export const fileGitStatusCasesBySource = new Map(
  [
    [5, "git-status-rename-paths", "retains both paths of a rename"],
    [
      14,
      "git-status-split-output",
      "assembles a record split across process reads",
    ],
    [
      24,
      "git-status-conflict-order",
      "retains an unmerged record in stream order",
    ],
    [
      49,
      "git-status-untracked-directory-expansion",
      "lists untracked descendants in place",
      "Git expands untracked directories in order. Yomni limits the output size; ORCA also caps the number of entries.",
    ],
  ].map(([line, id, title, missing]) => [
    `src/shared/git/status/git-status-porcelain-parser.test.ts:${line}`,
    [
      {
        id,
        testName: `ORCA Git status ${title}`,
        migrated: true,
        ...(missing ? { missing } : {}),
      },
    ],
  ]),
);

const codexPatchSource =
  "src/main/codex/structured/items/codex-file-change-diff.test.ts";

export const codexPatchCardCasesBySource = new Map(
  [
    [
      51,
      [
        {
          id: "codex-patch-multiple-files",
          testName: "names all four edited, added, deleted and moved files",
        },
      ],
    ],
    [
      83,
      [
        {
          id: "codex-patch-history-rename",
          testName: "keeps the rename destination from keyed history",
          missing:
            "The saved keyed record is rendered directly. This test does not run an external Codex rollout import.",
        },
      ],
    ],
    [
      103,
      [
        {
          id: "codex-patch-document-embedded-diff",
          testName: "does not label files using a diff embedded in a document",
        },
      ],
    ],
    [
      121,
      [
        {
          id: "codex-patch-equal-count-embedded-diff",
          testName: "keeps an equally sized embedded patch as literal text",
        },
      ],
    ],
    [
      152,
      ["tab", "newline", "leading space", "trailing space"].map((label) => ({
        id: `codex-patch-path-${label.replaceAll(" ", "-")}`,
        testName: `preserves a path containing ${label}`,
      })),
    ],
    [
      204,
      [
        {
          id: "codex-patch-large-output",
          testName: "preserves every file in a large saved patch",
          missing:
            "Yomni pages the structured diff. ORCA tests fallback to a raw output item after truncation of its wire preview.",
        },
      ],
    ],
  ].map(([line, variants]) => [
    `${codexPatchSource}:${line}`,
    variants.map((variant) => ({
      ...variant,
      testName: `ORCA Codex patch ${variant.testName}`,
      migrated: true,
    })),
  ]),
);

export const codexPatchPersistenceCasesBySource = new Map([
  [
    `${codexPatchSource}:176`,
    [
      {
        id: "codex-patch-restored-metadata",
        testName:
          "ORCA Codex patch restores file metadata when the completed item omits changes",
        migrated: true,
      },
    ],
  ],
]);

export const backendCasesBySource = new Map([
  ...codexTransportCases,
  ...gitProcessBytesCases,
  ...gitRemoteErrorCases,
  ...savedCloneCases,
  ...terminalEscapeCases,
  ...terminalLinkCases,
  ...terminalStreamCases,
  ...worktreeCasesBySource,
  ...gitReviewCasesBySource,
  ...terminalInputCasesBySource,
  ...fileGitStatusCasesBySource,
  ...codexPatchCardCasesBySource,
  ...codexPatchPersistenceCasesBySource,
]);
