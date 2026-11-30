import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { expect, it, vi } from "vitest";
import { activateForTest } from "./command-fixture";

const original = "\uFEFFfirst line\r\nsecond line\r\n";
const manual = "\uFEFFfirst line\r\nuser kept this line\r\n";
const agent = "\uFEFFagent changed first line\r\nsecond line\r\n";
const rebased = "\uFEFFagent changed first line\r\nuser kept this line\r\n";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-overwrite-conflict-"));
  const path = join(root, "draft.txt");
  const scope = {
    workspacePath: root,
    projectId: "project",
    sessionId: "session",
    runId: "run",
    signal: new AbortController().signal,
  };
  const { client, close } = await activateForTest({
    storagePath: root,
    signal: scope.signal,
  });
  await client.setApprovalMode("ask");
  await writeFile(path, original);
  let call = 0;

  async function execute(
    name: "filesystem_read" | "filesystem_create",
    input: Record<string, unknown>,
    current = scope,
  ) {
    const executor = await client.openExecutor(current);
    return JSON.parse(
      await executor.execute({ id: "file-" + ++call, name, input }, current),
    );
  }

  async function approve(
    result: Promise<unknown>,
    beforeApproval?: () => Promise<void>,
  ) {
    let settled = false;
    void result.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    let approvalId: string | undefined;
    await vi.waitFor(async () => {
      const snapshot = await client.approvals();
      approvalId = snapshot.pending[0]?.id;
      expect(!!approvalId || settled).toBe(true);
    });
    if (approvalId) {
      await beforeApproval?.();
      await client.resolveApproval(approvalId, true);
    } else if (beforeApproval) {
      throw new Error("Expected a real approval before changing the file");
    }
    return result;
  }

  return {
    scope,
    path,
    read: (input: Record<string, unknown> = {}, current = scope) =>
      approve(
        execute("filesystem_read", { path: "draft.txt", ...input }, current),
      ),
    overwrite: (content: string, current = scope) =>
      execute(
        "filesystem_create",
        { path: "./draft.txt", content, overwrite: true },
        current,
      ),
    approve,
    approvals: () => client.approvals(),
    async dispose() {
      try {
        await close();
      } finally {
        const path = relative(tmpdir(), root);
        if (isAbsolute(path) || !path.startsWith("yomni-overwrite-conflict-"))
          throw new Error("Unexpected overwrite fixture directory");
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}

it("rejects a stale overwrite before approval until the same run rereads the entire file", async () => {
  const fs = await fixture();
  try {
    expect(await fs.read()).toMatchObject({
      startLine: 1,
      hasMore: false,
      endLine: 2,
    });
    await writeFile(fs.path, manual);
    for (const input of [{ maxLines: 1 }, { startLine: 2 }]) {
      await fs.read(input);
      expect(JSON.stringify(await fs.overwrite(agent))).toContain(
        "Read the entire file again",
      );
      expect((await fs.approvals()).pending).toHaveLength(0);
      expect(await readFile(fs.path, "utf8")).toBe(manual);
    }
    await fs.read({}, { ...fs.scope, runId: "other-run" });
    await fs.read({}, { ...fs.scope, sessionId: "other-session" });
    expect(JSON.stringify(await fs.overwrite(agent))).toContain(
      "Read the entire file again",
    );

    expect(await fs.read({ maxLines: 2 })).toMatchObject({
      startLine: 1,
      hasMore: false,
      endLine: 2,
    });
    expect(await fs.approve(fs.overwrite(rebased))).toMatchObject({
      status: "applied",
    });
    expect(await readFile(fs.path, "utf8")).toBe(rebased);
  } finally {
    await fs.dispose();
  }
});

it("allows an unchanged file and consecutive writes based on this run's committed bytes", async () => {
  const fs = await fixture();
  try {
    await fs.read();
    expect(await fs.approve(fs.overwrite(agent))).toMatchObject({
      status: "applied",
    });
    expect(await fs.approve(fs.overwrite(rebased))).toMatchObject({
      status: "applied",
    });
    expect(await readFile(fs.path, "utf8")).toBe(rebased);
    await writeFile(fs.path, manual);
    expect(JSON.stringify(await fs.overwrite(agent))).toContain(
      "Read the entire file again",
    );
    expect(await readFile(fs.path, "utf8")).toBe(manual);
  } finally {
    await fs.dispose();
  }
});

it("keeps the existing version check after the overwrite preview is opened", async () => {
  const fs = await fixture();
  try {
    await fs.read();
    const result = await fs.approve(fs.overwrite(agent), () =>
      writeFile(fs.path, manual),
    );
    expect(JSON.stringify(result)).toMatch(/File changed since preview/i);
    expect(await readFile(fs.path, "utf8")).toBe(manual);
  } finally {
    await fs.dispose();
  }
});

it("blocks accidental recreation after a full read without leaking observations across runs", async () => {
  const fs = await fixture();
  try {
    await fs.read();
    await rm(fs.path);
    expect(JSON.stringify(await fs.overwrite(agent))).toContain(
      "Read the entire file again",
    );
    expect((await fs.approvals()).pending).toHaveLength(0);
    await expect(readFile(fs.path)).rejects.toMatchObject({ code: "ENOENT" });

    expect(
      await fs.approve(
        fs.overwrite(agent, { ...fs.scope, runId: "unrelated" }),
      ),
    ).toMatchObject({ status: "applied" });
    expect(await readFile(fs.path, "utf8")).toBe(agent);
  } finally {
    await fs.dispose();
  }
});
