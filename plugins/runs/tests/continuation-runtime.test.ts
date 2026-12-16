import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { runOwnerFixture as fixture } from "../../../tools/test-fixtures/run-owner-vitest";
import type { RunId } from "@yomni/contracts";

const selection = { profileId: "test-profile", model: "example", reasoningEffort: "none" as const };

it.each([undefined, "project-a"])(
  "hides only one interrupted turn through a provider restart and a new stop in %s",
  async projectId => {
    const h = await fixture({ block: true });
    const chat = await h.workflow.create(projectId);
    const resource = await h.resources.allocate();
    await h.workflow.setWorkspaceBinding(chat.id, projectId, { resourceId: resource.id, path: resource.path });
    const scope = { sessionId: chat.id, ...(projectId ? { projectId } : {}) };
    const start = { ...scope, selection, content: "keep this message" };
    const stop = async (owner: typeof h) => {
      const { runId } = await owner.client.start(start);
      await owner.entered;
      await owner.client.cancel(runId);
      await expect.poll(async () => (await owner.workflow.get(chat.id))?.run)
        .toMatchObject({ runId, status: "cancelled" });
      return { ...scope, runId };
    };
    const old = await stop(h);
    const history = (await h.workflow.get(chat.id))!.messages;
    const api = (owner: typeof h) => owner.consumer.services!.continuations!;
    const offer = (owner: typeof h, target: typeof old) =>
      api(owner).call("offer", { args: [target] }, scope) as Promise<{ state: string; witness: string; runId: RunId }>;
    const active = await offer(h, old);
    expect(active).toMatchObject({ state: "pending", runId: old.runId, witness: expect.any(String) });
    const hide = { args: [{ ...old, witness: active.witness }] };
    await expect(api(h).call("dismiss", hide, { ...scope, sessionId: randomUUID() }))
      .rejects.toThrow("bound to this operation");
    await expect(api(h).call("dismiss", hide, scope)).resolves.toEqual({ dismissed: true, unconfirmed: false });
    expect((await offer(h, old)).state).toBe("hidden");
    await h.runtime.close();

    const reopened = await fixture({ root: h.root, block: true });
    expect((await offer(reopened, old)).state).toBe("hidden");
    await expect(reopened.client.start({ ...start, content: "", resumeRunId: old.runId, submissionId: randomUUID() }))
      .rejects.toThrow("latest turn");
    expect(reopened.calls).not.toContain("model");
    expect((await reopened.workflow.get(chat.id))!.messages).toEqual(history);

    const next = await stop(reopened);
    expect(next.runId).not.toBe(old.runId);
    await expect(api(reopened).call("dismiss", hide, scope)).resolves.toMatchObject({ dismissed: false });
    expect((await offer(reopened, next)).state).toBe("pending");
    await reopened.runtime.close();

    const final = await fixture({ root: h.root });
    const resume = { ...start, content: "", resumeRunId: next.runId, submissionId: randomUUID() };
    const receipt = await final.client.start(resume);
    await expect.poll(async () => (await final.workflow.get(chat.id))?.run)
      .toMatchObject({ runId: receipt.runId, status: "completed" });
    expect((await final.client.start(resume)).runId).toBe(receipt.runId);
    expect((await offer(final, next)).state).toBe("hidden");
    expect(final.calls.filter(call => call === "model")).toHaveLength(1);
  }, 30_000,
);
