import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { ModelSelection } from "@yomni/contracts";
import { WorkbenchExecutionSettings } from "../ui/features/chat/WorkbenchExecutionSettings";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "zh" } }),
}));
vi.mock("@yomni/ui/chat", async () => {
  const { createElement } = await import("react");
  return {
    ChatToolbarButton: (props: {
      children: React.ReactNode;
      disabled?: boolean;
    }) => createElement("button", { disabled: props.disabled }, props.children),
  };
});
vi.mock("@yomni/ui/dialog", async () => {
  const { createElement } = await import("react");
  return {
    Dialog: (props: { children: React.ReactNode }) =>
      createElement("main", null, props.children),
    DialogSection: (props: { children: React.ReactNode; title: string }) =>
      createElement("section", { "aria-label": props.title }, props.children),
  };
});
vi.mock("../ui/features/chat/ModelMenu", async () => {
  const { createElement } = await import("react");
  return {
    ModelMenu: (props: { selection: ModelSelection; disabled: boolean; nextTurn?: boolean }) =>
      createElement(
        "button",
        { disabled: props.disabled, "data-model": props.selection.model, "data-next-turn": props.nextTurn || undefined },
        props.selection.model,
      ),
  };
});

const selection: ModelSelection = {
  profileId: "profile",
  model: "canvas-default",
  reasoningEffort: "medium",
};
const props = {
  profiles: [],
  selection,
  overridden: true,
  disabled: false,
  available: true,
  modelFailure: "",
  workspaceFailure: "",
  onChange: vi.fn(),
  onReset: vi.fn(),
  onSettings: vi.fn(),
};

test("role policy model remains locked and separate from the new independent task default", () => {
  const roleSelection = { ...selection, model: "role-model" };
  const html = renderToStaticMarkup(
    createElement(WorkbenchExecutionSettings, {
      ...props,
      currentRole: { name: "Researcher", selection: roleSelection },
    }),
  );
  expect(html).toContain('aria-label="当前角色会话"');
  expect(html).toContain("Researcher");
  expect(html).toContain('aria-label="角色固定模型"');
  expect(html).toContain('<span title="role-model">role-model</span>');
  expect(html).not.toContain('data-model="role-model"');
  expect(html).toContain('aria-label="新独立任务模型"');
  expect(html).toContain('<button data-model="canvas-default">');
  expect(roleSelection.model).toBe("role-model");
});

test("ordinary workbench keeps the next-turn picker available during an active run", () => {
  const html = renderToStaticMarkup(
    createElement(WorkbenchExecutionSettings, { ...props, nextTurn: true }),
  );
  expect(html).not.toContain("当前角色会话");
  expect(html).toContain('aria-label="后续任务模型"');
  expect(html).toContain('<button data-model="canvas-default" data-next-turn="true">');
});

test("draft settings identify the current draft rather than a canvas override or parent role", () => {
  const html = renderToStaticMarkup(
    createElement(WorkbenchExecutionSettings, {
      ...props,
      draft: true,
      workspace: { projectId: "project", source: "session" },
    }),
  );
  expect(html).toContain('aria-label="当前草稿模型"');
  expect(html).toContain('aria-label="草稿执行模型"');
  expect(html).toContain("当前草稿");
  expect(html).not.toContain("画布覆盖");
  expect(html).not.toContain("当前角色会话");
  expect(html).toContain("新会话目录");
  expect(html).not.toContain("当前会话目录");
});
