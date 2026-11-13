import assert from "node:assert/strict";
import test from "node:test";
import { agentText, agentErrorMessage } from "../src/localization.ts";

test("agent notices follow locale changes in either direction", () => {
  const en = "Saved. Applies to new conversations.";
  const zh = agentText("zh-CN", en);
  assert.equal(zh, "已保存，将在新会话中生效");
  assert.equal(agentText("en", zh), en);
  assert.equal(agentText("zh-TW", en), zh);
  assert.equal(agentText("en", "我的代码审查员"), "我的代码审查员");
});

test("known validation errors are localized and internal errors stay diagnostic", () => {
  assert.equal(
    agentErrorMessage(new Error("配置已在其他窗口更新，请刷新后重试"), "en"),
    "Configuration changed in another window. Refresh and retry.",
  );
  assert.equal(
    agentErrorMessage(new Error("Invalid icon. Select another icon."), "zh-CN"),
    "图标无效，请重新选择",
  );
  assert.equal(
    agentErrorMessage(
      new Error("RemoteHostError: D:/private/internal-path"),
      "en",
    ),
    "Could not complete the action. Retry, or check that the plugin is enabled.",
  );
});
