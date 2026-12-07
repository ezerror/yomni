import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sanitizeCommandDiagnostic } from "@yomni/plugin-sdk/workspace-process";
import {
  gitRunner,
  readGit,
  syncGit,
  type Commands,
  type GitRunner,
} from "../src/git";

// Scenario inputs adapted from ORCA's git-remote-error.test.ts.
// See THIRD_PARTY_NOTICES.txt in this plugin.
const fixtures = JSON.parse(
  readFileSync(
    new URL("./orca-git-remote-error-fixtures.json", import.meta.url),
    "utf8",
  ),
) as {
  url: [string, string][];
  stale: string[];
  unrelated: string[];
  submodule: string[];
};

function runPush(stderr: string) {
  const commands = {
    execute: async (id: string) => {
      if (id === "yomni.process.start") return { processId: "fixture-git" };
      if (id === "yomni.process.read")
        return {
          status: "exited",
          nextCursor: stderr.length,
          chunks: [{ stream: "stderr", data: stderr }],
          exit: { code: 1 },
        };
      if (id === "yomni.process.release") return {};
      throw new Error(`Unexpected command: ${id}`);
    },
  } as Commands;
  return gitRunner(commands, ".", new AbortController().signal)(["push"]);
}

for (const [i, [input, expected]] of fixtures.url.entries()) {
  test(`ORCA Git redacts URL user-info example ${i + 1}`, () => {
    assert.equal(sanitizeCommandDiagnostic(input), expected);
  });
}

const failureTail = "error: failed to push some refs to 'origin'";
for (const [i, url] of fixtures.stale.entries()) {
  test(`ORCA Git redacts ANSI-bearing stale lease URL example ${i + 1}`, async () => {
    const input = [
      `Command failed: git push ${url}`,
      " ! [rejected] main -> main (stale\x1b[31m info\x1b[m)",
      failureTail,
    ].join("\n");
    await assert.rejects(runPush(input), {
      message: [
        "Command failed: git push https://example.com/repo.git",
        " ! [rejected] main -> main (stale info)",
        failureTail,
      ].join("\n"),
    });
  });
}

test("ORCA Git requires the stale lease rejection on one line", async () => {
  await assert.rejects(
    runPush(
      `Command failed: git push\n !\n [rejected] main (stale info)\n${failureTail}`,
    ),
    { message: failureTail },
  );
});

for (const [i, message] of fixtures.unrelated.entries()) {
  test(`ORCA Git ignores unrelated stale info example ${i + 1}`, async () => {
    await assert.rejects(
      runPush(`Command failed: git push\n${message}\n${failureTail}`),
      {
        message: failureTail,
      },
    );
  });
}

test("ORCA Git keeps redacted local pre-push hook diagnostics", async () => {
  const input = [
    "Command failed: git push https://fixture:synthetic-one@example.invalid/repo.git HEAD",
    "husky - pre-push hook failed",
    "eslint found 2 errors",
    "error: failed to push some refs to 'https://synthetic-two@example.invalid/repo.git'",
  ].join("\n");
  await assert.rejects(runPush(input), (error: Error) => {
    assert.match(error.message, /husky - pre-push hook failed/);
    assert.match(error.message, /eslint found 2 errors/);
    assert.match(
      error.message,
      /error: failed to push some refs to 'https:\/\/example\.invalid\/repo\.git'/,
    );
    assert.doesNotMatch(error.message, /fixture|synthetic-one|synthetic-two/);
    return true;
  });
});

test("ORCA Git leaves a remote pre-receive rejection classified as remote", async () => {
  await assert.rejects(
    runPush(
      [
        "Command failed: git push origin main",
        "remote: pre-receive hook declined",
        "remote: eslint failed in hosted checks",
        failureTail,
      ].join("\n"),
    ),
    { message: failureTail },
  );
});

for (const [i, message] of fixtures.submodule.entries()) {
  test(`ORCA Git redacts submodule push failure example ${i + 1}`, async () => {
    await assert.rejects(runPush(message), {
      message:
        "Submodule 'https://example.com/repo.git' has remote changes. Pull inside the submodule, then try again.",
    });
  });
}

function pullFixture(upstream: string | Error, pullError: Error) {
  const calls: string[][] = [];
  const git: GitRunner = async (args) => {
    if (args.includes("@{upstream}")) {
      if (upstream instanceof Error) throw upstream;
      return upstream;
    }
    if (args[0] === "pull") {
      calls.push(args);
      throw pullError;
    }
    return args[0] === "symbolic-ref" ? "main\n" : "";
  };
  return { git, calls };
}

test("ORCA Git propagates a fatal ambiguous ref unrelated to the upstream", async () => {
  const unrelated = new Error(
    "fatal: ambiguous argument 'feature': unknown revision or path not in the working tree.",
  );
  const { git } = pullFixture(unrelated, new Error("Unexpected pull"));
  await assert.rejects(readGit(git), (error) => error === unrelated);
});

test("ORCA Git checks a divergent pull with a known upstream", async () => {
  const error = new Error(
    "fatal: Need to specify how to reconcile divergent branches.",
  );
  const { git, calls } = pullFixture("origin/main\n", error);
  await assert.rejects(syncGit(git, "pull"), (reason) => reason === error);
  assert.deepEqual(calls, [["pull", "--ff-only"]]);
});

test("ORCA Git respects an explicit fast-forward-only pull", async () => {
  const error = new Error("fatal: Not possible to fast-forward, aborting.");
  const { git, calls } = pullFixture("origin/main\n", error);
  await assert.rejects(syncGit(git, "pull"), (reason) => reason === error);
  assert.deepEqual(calls, [["pull", "--ff-only"]]);
});

test("ORCA Git does not retry a pull after an unrelated failure", async () => {
  const error = new Error("fatal: Could not resolve host.");
  const { git, calls } = pullFixture("origin/main\n", error);
  await assert.rejects(syncGit(git, "pull"), (reason) => reason === error);
  assert.deepEqual(calls, [["pull", "--ff-only"]]);
});

test("Git diagnostics omit a partial first line after the output cap", async () => {
  const partial =
    "https://user:" + "x".repeat(8192) + "synthetic-leak@example.invalid";
  await assert.rejects(runPush(`${partial}\n${failureTail}`), {
    message: failureTail,
  });
});
