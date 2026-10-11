import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  ComposerStartJournal,
  type ComposerStartReceipt,
} from "../apps/desktop/src/main/plugin-surfaces/composer-start-journal";

const scope = {
  owner: "plugin",
  projectId: "p",
  workbenchId: "plugin.canvas",
  workspaceKey: "canvas",
  draftId: "11111111-1111-4111-8111-111111111111",
  revision: 2,
};
const receipt = {
  sessionId: "22222222-2222-4222-8222-222222222222",
  runId: "33333333-3333-4333-8333-333333333333",
  messageId: "user",
};
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "composer-start-journal-"));
  const path = join(directory, "journal.json");
  return {
    directory,
    path,
    journal: new ComposerStartJournal(path),
    close: () => rm(directory, { recursive: true, force: true }),
  };
}
test("exact receipts persist before returning and revision changes never authorize a second start", async () => {
  const f = await fixture();
  try {
    const execute = vi.fn(async () => receipt);
    expect(await f.journal.start(scope, async () => {}, execute)).toEqual(
      receipt,
    );
    const reopened = new ComposerStartJournal(f.path);
    expect(await reopened.lookup(scope)).toEqual({ revision: 2, receipt });
    await expect(
      reopened.start({ ...scope, revision: 3 }, async () => {}, execute),
    ).rejects.toThrow("already claimed");
    expect(execute).toHaveBeenCalledOnce();
    expect(
      await reopened.lookup({ ...scope, projectId: "other" }),
    ).toBeUndefined();
    expect(await reopened.lookup({ ...scope, owner: "other" })).toBeUndefined();
  } finally {
    await f.close();
  }
});
test("executor failure and revocation after claiming remain uncertain across restart without resending", async () => {
  const f = await fixture();
  try {
    const execute = vi.fn(async () => {
      throw new Error("lost startup response");
    });
    await expect(
      f.journal.start(scope, async () => {}, execute),
    ).rejects.toThrow("lost startup");
    const reopened = new ComposerStartJournal(f.path);
    expect(await reopened.lookup(scope)).toEqual({ revision: 2 });
    await expect(
      reopened.start(scope, async () => {}, execute),
    ).rejects.toThrow("already claimed");
    expect(execute).toHaveBeenCalledOnce();
    const revoked = {
      ...scope,
      draftId: "44444444-4444-4444-8444-444444444444",
    };
    const validate = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("revoked"));
    await expect(reopened.start(revoked, validate, execute)).rejects.toThrow(
      "revoked",
    );
    expect(execute).toHaveBeenCalledOnce();
    expect(await reopened.lookup(revoked)).toEqual({ revision: 2 });
  } finally {
    await f.close();
  }
});
test("claims serialize competing windows but do not lock unrelated executing drafts", async () => {
  const f = await fixture();
  try {
    let release!: (receipt: ComposerStartReceipt) => void;
    let claimed!: () => void;
    const entered = new Promise<void>((resolve) => {
      claimed = resolve;
    });
    const execute = vi.fn(() => {
      claimed();
      return new Promise<typeof receipt>((resolve) => {
        release = resolve;
      });
    });
    const first = f.journal.start(scope, async () => {}, execute);
    await entered;
    await expect(
      f.journal.start(scope, async () => {}, execute),
    ).rejects.toThrow("already claimed");
    const other = { ...scope, draftId: "55555555-5555-4555-8555-555555555555" };
    expect(
      await f.journal.start(
        other,
        async () => {},
        async () => receipt,
      ),
    ).toEqual(receipt);
    expect(execute).toHaveBeenCalledOnce();
    release(receipt);
    await first;
  } finally {
    await f.close();
  }
});
test("corrupt or unwritable journals fail closed before invoking an executor", async () => {
  const f = await fixture();
  try {
    const execute = vi.fn(async () => receipt);
    await writeFile(f.path, "{");
    await expect(
      f.journal.start(scope, async () => {}, execute),
    ).rejects.toThrow();
    await expect(f.journal.lookup(scope)).rejects.toThrow();
    const unavailable = new ComposerStartJournal(join(f.path, "child.json"));
    await expect(
      unavailable.start(scope, async () => {}, execute),
    ).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});
