import { expect, it, vi } from "vitest";
import type { SessionId } from "@modera/contracts";
import { RunService } from "../apps/desktop/src/main/services/run-service";

it.each([false, true])(
  "holds the start reservation during deletion and releases it after settlement (%s)",
  async (fails) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const remove = vi.fn(async () => {
      await gate;
      if (fails) throw new Error("disk failure");
    });
    const service = new RunService(
      { deleteMessageTurn: remove } as never,
      {} as never,
      {} as never,
      () => {},
    );
    const id = "session" as SessionId;
    const input = {
      sessionId: id,
      projectId: "p",
      content: "new",
      selection: {
        profileId: "profile",
        model: "test",
        reasoningEffort: "none" as const,
      },
    };
    const deleting = service.deleteMessageTurn(id, "p", "message", "revision");
    await expect(service.start(input)).rejects.toMatchObject({
      code: "CONFLICT",
      source: "run",
      retryable: true,
    });
    await expect(service.retryQueued(input)).rejects.toMatchObject({
      code: "CONFLICT",
      source: "run",
      retryable: true,
    });
    await expect(
      service.deleteMessageTurn(id, "p", "message", "revision"),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      source: "run",
      retryable: true,
    });
    release();
    if (fails) await expect(deleting).rejects.toThrow("disk failure");
    else await deleting;
    remove.mockResolvedValueOnce(undefined);
    await service.deleteMessageTurn(id, "p", "message", "revision");
    expect(remove).toHaveBeenCalledTimes(2);
  },
);
