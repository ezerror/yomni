import { expect, it } from "vitest";
import { terminalWorkspaceEffects } from "../src/workspace-effects";
import { isReadonlyShellCommand } from "../src/readonly-shell-command";

it.each([
  "ls -la",
  "pwd",
  "find . -maxdepth 2 -type d",
  "ls -la /tmp | head -20",
  "find . -name '*.ts' -print | sort | head -n 20",
  "cd '/a path' && ls -la",
  "set -euo pipefail; pwd; ls",
  "set -x && ls",
  "ls missing 2>/dev/null || true",
  "ls 2>&1",
  "ls >/dev/null",
  "ls;\npwd",
  "# inspect\nls -la",
  "cat 'semi;colon.txt'",
  "printf '%s\\n' '$(literal)'",
  "sed -n '1,200p' file",
  "sed -n '1,$p' file",
  "git -C /tmp status --short",
  "git diff --stat",
  "git branch --list 'main*'",
  "git config --get remote.origin.url",
  "rg --files",
  "rg -n 'word' .",
  "ls \\\n -la",
  "ls 'quoted>filename'",
  "test -d src && ls src",
])("skips optional snapshots for read-only shell command %s", (command) => {
  expect(isReadonlyShellCommand(command)).toBe(true);
});
it.each([
  "ls; rm file",
  "ls && touch file",
  "ls || mkdir missing",
  "ls\nrm file",
  "ls > output",
  "ls >> output",
  "ls >/dev/null-not-a-device",
  "ls > /dev/null/file",
  "ls | tee output",
  "ls | sh",
  "ls $(touch file)",
  'ls "$(touch file)"',
  "echo `touch file`",
  "# comment\ntouch file",
  "ls 'unterminated",
  "ls \\",
  "find . -delete",
  "find . -exec touch file \\;",
  "find . -fprint output",
  "sort -ooutput input",
  "sort --output=output input",
  "uniq input output",
  "sed -i s/a/b/ file",
  "sed -n '1w output' file",
  "sed -f script file",
  "sed -n '1p' file -e 'e touch output'",
  "git tag --list --delete tag",
  "find . -fls output",
  "git branch new-branch",
  "git tag new-tag",
  "git remote add x url",
  "git reflog expire --all",
  "git diff --output=out",
  "git -c diff.external=tool diff",
  "rg --pre=script pattern .",
  "node script.js",
  "python -c 'print(1)'",
  "sh -c 'ls'",
  "source config; ls",
  "for f in *; do cat file; done",
  "ls < input",
  "ls >(cat)",
  "eval ls",
  "COMMAND=rm; $COMMAND file",
  "",
])(
  "retains optional snapshots for unknown or mutating shell command %s",
  (command) => {
    expect(isReadonlyShellCommand(command)).toBe(false);
  },
);

it("keeps change tracking for ambiguous terminal writes and skips ordinary read pipelines", () => {
  const effects = (command: unknown) =>
    terminalWorkspaceEffects("terminal_execute", { command });
  const changes = [
    "sort --o=result input",
    "sort --out result input",
    "sort -uo result input",
    "find *",
    'find . -name x -"delete"',
    "find . -name '*.log' -{delete,print}",
    "sed -n 1p *",
    "sed -n 1p -i input",
    "tree -H . -L 1 -R",
    "tree -aR",
    "date 010100002027",
    "date -u 01010000.15",
    "git -C src --no-pager diff --output=out",
    "git log --out=file",
    "cat a 2>&1out",
    "git push",
    "unrecognized-tool status",
    undefined,
  ];
  expect(changes.filter((command) => !effects(command))).toEqual([]);
  const reads = [
    "git log --oneline -5 && rg -n foo src | head",
    'git -C /repo --no-pager status && cat "a b" && ls *.ts',
    "git --no-pager -C src diff --stat",
    "find . -name '*.ts' -print",
    "sed -n 1p 'file.txt'",
    "date -u +%Y%m%d",
    "tree -L 1",
    "sort -u input",
  ];
  expect(reads.filter(effects)).toEqual([]);
});

it("leaves change tracking enabled for malformed and unknown terminal actions", () => {
  for (const action of ["start", "send", "stop", "unknown", ["read"], null])
    expect(terminalWorkspaceEffects("terminal_session", { action })).toBe(true);
  for (const action of ["read", "list", "logs", "read_log"])
    expect(terminalWorkspaceEffects("terminal_session", { action })).toBe(
      false,
    );
  expect(terminalWorkspaceEffects("unknown_tool", { action: "read" })).toBe(
    true,
  );
});
