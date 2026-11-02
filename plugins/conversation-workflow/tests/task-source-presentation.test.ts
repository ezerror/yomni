import { expect, it } from "vitest";
import { localizeMetadata } from "@anypal/contracts";
import { conversationOwner } from "../../../tools/test-fixtures/conversation-owner";
import { isTaskSourcePresentation } from "../src/task-source-presentation";

it("persists localized source labels for unrelated plugins without changing task navigation", async () => {
  const { conversations: service } = await conversationOwner();
  for (const owner of ["example.tasks", "other.operations"]) {
    const conversation = await service.create("project");
    const source = {
      owner,
      taskId: "task",
      workbenchId: `${owner}.workbench`,
      projectId: "project",
      presentation: {
        label: "Task step",
        icon: "workflow" as const,
        panel: { id: `${owner}.canvas`, resource: "flow" },
        locales: {
          zh: { title: "任务步骤" },
          "zh-CN": { title: "工作流节点" },
        },
      },
    };
    await service.setScheduledSource(conversation.id, source);
    source.presentation.locales.zh.title = "Changed by caller";
    const saved = (await service.get(conversation.id))!.scheduledSource!
      .presentation!;
    expect(isTaskSourcePresentation(saved)).toBe(true);
    for (const [locale, title] of [
      ["zh-CN", "工作流节点"],
      ["zh-TW", "任务步骤"],
      ["fr-FR", "Task step"],
    ]) {
      const localized = localizeMetadata(
        { ...saved, title: saved.label },
        locale!,
      );
      expect(localized.title).toBe(title);
      expect(localized.panel).toEqual({
        id: `${owner}.canvas`,
        resource: "flow",
      });
      expect(localized.icon).toBe("workflow");
    }
    expect((await service.get(conversation.id))!.scheduledSource).toMatchObject(
      { owner, taskId: "task", workbenchId: `${owner}.workbench` },
    );
  }
});

it("admits existing labels and strictly validates translated display fields", () => {
  expect(isTaskSourcePresentation({ label: "Task step" })).toBe(true);
  expect(
    isTaskSourcePresentation({
      label: "Task step",
      locales: { "zh-CN": { title: "任务步骤" } },
    }),
  ).toBe(true);
  expect(isTaskSourcePresentation({ label: " ".repeat(81) + "Task" })).toBe(true);
  expect(isTaskSourcePresentation({ label: "Task", locales: { zh: { title: "x".repeat(81) } } })).toBe(true);
  for (const value of [
    { label: "" },
    { label: " ".repeat(81) },
    { label: "Task", locales: [] },
    { label: "Task", locales: { zh: { title: " " } } },
    { label: "Task", locales: { zh: { title: 3 } } },
    {
      label: "Task",
      locales: { zh: { title: "任务", panel: { id: "foreign.canvas" } } },
    },
    { label: "Task", locales: { zh: { title: "任务", label: "Other" } } },
    { label: "Task", panel: { id: "example.canvas", extra: true } },
    { label: "Task", extra: true },
  ])
    expect(isTaskSourcePresentation(value)).toBe(false);
});
