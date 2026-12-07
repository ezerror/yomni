import { expect, it, vi } from "vitest";
import type { SessionId } from "@yomni/contracts";
import { RunService } from "../src/run-service";

it.each([
  {
    label: "unbound draft",
    existing: false,
    resource: undefined,
    prepares: true,
  },
  {
    label: "already bound",
    existing: true,
    resource: undefined,
    prepares: false,
  },
  {
    label: "explicit resource",
    existing: false,
    resource: "chosen",
    prepares: false,
  },
  {
    label: "already bound conversation with an explicit resource",
    existing: true,
    resource: "chosen",
    prepares: false,
  },
])(
  "preserves workspace preparation eligibility for an $label",
  async ({ existing, resource, prepares }) => {
    const project = "project";
    const session = "session" as SessionId;
    const primary = { resourceId: "default", path: "/project" };
    let binding = existing
      ? { resourceId: "existing", path: "/worktree" }
      : undefined;
    const resolve = vi.fn(
      async (_projectId, _sessionId, requested?: string) => {
        binding ??= requested
          ? { resourceId: requested, path: "/selected" }
          : primary;
        return binding.path;
      },
    );
    const service = new RunService(
      {
        get: async () => ({ messages: [], workspaceBinding: binding }),
      } as never,
      {} as never,
      {} as never,
      () => {},
      undefined,
      undefined,
      resolve,
    );
    const start = vi
      .spyOn(
        service as unknown as {
          startReserved: (...args: unknown[]) => Promise<unknown>;
        },
        "startReserved",
      )
      .mockResolvedValue({ runId: "started" });
    const plan = vi.fn(async () => undefined);
    service.setWorkspacePreparation({
      plan,
      prepare: vi.fn(),
      bind: vi.fn(),
    });
    await service.start({
      projectId: project,
      sessionId: session,
      content: "Use this workspace",
      selection: {
        profileId: "local",
        model: "fixture",
        reasoningEffort: "none",
      },
      executionMode: "default",
      ...(resource ? { workspaceResource: resource } : {}),
    });
    expect(resolve).toHaveBeenCalledWith(
      project,
      session,
      existing ? undefined : resource,
    );
    expect(plan).toHaveBeenCalledTimes(prepares ? 1 : 0);
    if (prepares)
      expect(plan).toHaveBeenCalledWith(
        expect.objectContaining({
          workspacePath: primary.path,
          runId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
        }),
      );
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ workspacePath: binding?.path }),
      undefined,
      expect.any(Symbol),
    );
  },
);
