import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PluginManifest } from "@yomni/contracts";
import { ExtensionPoints } from "../ui/ExtensionPoints";
import { PluginCapabilities } from "../ui/PluginCapabilities";
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "zh-CN" } }),
}));
const manifest: PluginManifest = {
  apiVersion: 1,
  main: "index.js",
  id: "example.review",
  name: "Review",
  version: "1.0.0",
  permissions: ["yomni.clipboard.write"],
  extensions: ["yomni.ui.panel", "yomni.ui.panel"],
  declarations: {
    provides: {
      capabilities: [
        {
          id: "example.review.preview",
          version: 1,
          title: "预览契约",
          inputSchema: { type: "object" },
        },
      ],
      providers: [
        {
          id: "example.review.viewer",
          capability: "yomni.files.open",
          version: 1,
          title: "审查查看器",
          command: "example.review.patch",
        },
      ],
      commands: [
        {
          id: "example.review.patch",
          title: "生成补丁",
          requiredPermissions: ["yomni.fs.read"],
          inputSchema: { type: "object" },
        },
      ],
    },
    consumes: {
      commands: [{ id: "yomni.clipboard.write", reason: "复制补丁" }],
      slots: [{
        id: "example.review.panel",
        target: { slot: "yomni.app-conversations.panels", version: 1 },
        content: { renderer: "example.review.panel" },
      }],
    },
  },
};
it("normalizes old and new panel names before deduplicating badges", () => {
  const output = renderToStaticMarkup(
    createElement(ExtensionPoints, { manifest }),
  );
  expect(output.match(/侧边栏/g)).toHaveLength(1);
});
it("shows provided and consumed declarations separately from required permissions", () => {
  const output = renderToStaticMarkup(
    createElement(PluginCapabilities, { manifest }),
  );
  for (const text of [
    "提供：Command",
    "预览契约",
    "审查查看器",
    "example.review.patch",
    "消费：Command",
    "yomni.clipboard.write",
    "复制补丁",
    "权限要求",
    "不代表已经授权",
  ])
    expect(output).toContain(text);
});

it.each([undefined, false, true])(
  "shows message placement only from an explicit manifest declaration (%s)",
  (messagePresentation) => {
    const declared = {
      ...manifest,
      declarations: {
        provides: {
          ui: [
            {
              id: "example.review.panel",
              slot: "yomni.ui.panel",
              ...(messagePresentation !== undefined
                ? { messagePresentation }
                : {}),
            },
          ],
        },
      },
    };
    const badges = renderToStaticMarkup(
      createElement(ExtensionPoints, { manifest: declared }),
    );
    const details = renderToStaticMarkup(
      createElement(PluginCapabilities, { manifest: declared }),
    );
    expect(badges.includes("消息正文")).toBe(messagePresentation === true);
    expect(details.includes("消息正文")).toBe(messagePresentation === true);
    expect(badges).toContain("侧边栏");
  },
);

it("displays static content, dynamic purpose and explicit conditions from the manifest", () => {
  const output = renderToStaticMarkup(
    createElement(PluginCapabilities, {
      manifest: {
        ...manifest,
        promptSections: [
          {
            id: "format",
            description: "文件格式",
            mode: "static",
            text: "使用命名链接",
          },
          {
            id: "project",
            description: "项目约定",
            mode: "dynamic",
            when: { anyToolAvailable: ["read_file"] },
          },
        ],
      },
    }),
  );
  for (const text of [
    "提供：提示词段落",
    "静态文本",
    "动态内容",
    "文件格式",
    "项目约定",
    "使用命名链接",
    "read_file",
  ])
    expect(output).toContain(text);
});
