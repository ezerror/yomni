import { expect, it, vi } from "vitest";
import type { AutomationOverviewEntry } from "@yomni/contracts";
import type {
  FrontendServiceOpenRequest,
  FrontendServiceTransport,
} from "@yomni/plugin-sdk/frontend-services";
import {
  automationOverviewRows,
  automationOverviewScope,
  readAutomationOverview,
} from "../ui/app/automation-overview-data";

function row(
  id: string,
  change: Partial<AutomationOverviewEntry> = {},
): AutomationOverviewEntry {
  return {
    id,
    title: id,
    trigger: { kind: "schedule" },
    target: { kind: "new-conversation" },
    next: { kind: "none" },
    state: "active",
    manage: { owner: "provider", workbenchId: "page", resource: id },
    ...change,
  };
}

function transport(respond: (alias: string) => Promise<unknown>) {
  const open = vi.fn(async (request: FrontendServiceOpenRequest) => ({
    id: request.alias,
  }));
  const next = vi.fn(async (id: string) => ({
    done: false as const,
    value: await respond(id),
  }));
  const close = vi.fn(async () => {});
  const api: FrontendServiceTransport = { call: vi.fn(), open, next, close };
  return { api, open, next, close };
}

it("requests both sources with an explicit independent scope and presents the available source", async () => {
  const independent = row("Independent message");
  const fixture = transport(async (alias) => {
    if (alias === "workflowAutomations")
      throw new Error("Fixture source unavailable");
    return [independent, row("Other project", { projectId: "other" })];
  });
  const result = await readAutomationOverview(
    fixture.api,
    automationOverviewScope("last-active-project", "independent").projectId,
    new AbortController().signal,
  );
  expect(result).toEqual({
    entries: [independent],
    unavailable: ["workflowAutomations"],
  });
  for (const alias of ["schedulerAutomations", "workflowAutomations"])
    expect(fixture.open).toHaveBeenCalledWith({
      kind: "call",
      alias,
      method: "list",
      input: {},
      scope: { projectId: undefined, sessionId: undefined },
    });
});

it("keeps independent navigation separate from the last active project", () => {
  expect(automationOverviewScope("last-active-project", "independent")).toEqual(
    {
      projectId: undefined,
      workspaceId: "independent",
    },
  );
  expect(automationOverviewScope("last-active-project", "recent")).toEqual({
    projectId: "last-active-project",
    workspaceId: "last-active-project",
  });
});

it("uses the selected project's scope and discards a response after that scope is left", async () => {
  const pending = Promise.withResolvers<AutomationOverviewEntry[]>();
  const fixture = transport(() => pending.promise);
  const controller = new AbortController();
  const read = readAutomationOverview(
    fixture.api,
    "project",
    controller.signal,
  );
  const rejected = expect(read).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(fixture.next).toHaveBeenCalledTimes(2));
  controller.abort();
  pending.resolve([row("Old project", { projectId: "project" })]);
  await rejected;
  expect(fixture.close).toHaveBeenCalledTimes(2);
  for (const [request] of fixture.open.mock.calls)
    expect(request.scope).toEqual({
      projectId: "project",
      sessionId: undefined,
    });
});

it("orders pending schedules by their next timestamp and keeps untimed events actionable", () => {
  const source = [
    row("Paused", { state: "paused" }),
    row("Event", { next: { kind: "on-event" } }),
    row("Later", { next: { kind: "scheduled", at: "2026-12-01T12:00:00Z" } }),
    row("Sooner", {
      next: { kind: "scheduled", at: "2026-12-01T14:00:00+03:00" },
    }),
    row("Completed", { state: "completed" }),
  ];
  expect(automationOverviewRows(source, "en").map(({ id }) => id)).toEqual([
    "Sooner",
    "Later",
    "Event",
    "Paused",
    "Completed",
  ]);
  expect(source[0]?.id).toBe("Paused");
});
