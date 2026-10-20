import { expect, it } from "vitest";
import { ToolRegistry } from "@modera/agent-host";
import { ExtensionTools } from "../apps/desktop/src/main/extensions/extension-tools";

it("selects discovery capabilities from the available catalog without requiring a named skill", () => {
  const registry = new ToolRegistry();
  const tools = Object.create(ExtensionTools.prototype) as ExtensionTools;
  let guidance = "";
  Object.assign(tools, {
    plugins: {
      registerHostPromptSections(_owner: string, sections: { text: string }[]) {
        guidance = sections[0]!.text;
      },
    },
  });
  tools.register(registry);
  expect(guidance).toContain("based on its description");
  expect(guidance).toContain("If none is available");
  expect(guidance).not.toContain("find-skills");
  expect(guidance).not.toContain("grill me");
  expect(guidance).toContain("do not reroute it through extensions_manage");
  expect(guidance).toContain("Verify command success");
});
