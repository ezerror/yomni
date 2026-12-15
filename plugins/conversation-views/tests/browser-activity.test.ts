import { expect, it } from "vitest";
import { browserStep } from "../ui/features/chat/browser-activity";

it("keeps browser activity concise while preserving the engine's description", () => {
  const call = { id: "step", name: "browser_navigate", input: { url: "https://example.org/path?tab=1" } };
  expect(browserStep(call, {}, "Navigate", false)).toEqual({ title: "Open", target: "example.org" });
  expect(browserStep({ ...call, title: "Review the workspace" }, { title: "Workspace" }, "Navigate", false))
    .toEqual({ title: "Review the workspace", target: "" });
  expect(browserStep({ ...call, name: "browser_type", input: { text: "private", selector: "#user" } }, {}, "Type", false))
    .toEqual({ title: "Type", target: "" });
  expect(browserStep({ ...call, name: "browser_focus", input: { instanceId: "internal" } }, {}, "Focus", true))
    .toEqual({ title: "切换到标签页", target: "" });
});
