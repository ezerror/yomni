import { expect, it } from "vitest";
import { RemoteHostError } from "@modera/contracts";
import { pluginOperationNotice } from "../apps/desktop/src/renderer/src/features/settings/plugins/PluginOperationNotice";

it("explains a folder import conflict without showing the IPC error", () => {
  const error = new RemoteHostError(
    "CONFLICT",
    "plugin-install-directory",
    "A directory import cannot be replaced by a market package: example.plugin",
    false,
  );
  const notice = pluginOperationNotice(error, "zh-CN");
  expect(notice).toMatchObject({
    directoryImport: true,
    title: "插件已从文件夹导入",
  });
  expect(notice.description).toContain("已安装");
  expect(notice.description).not.toContain("RemoteHostError");
  expect(notice.description).not.toContain("example.plugin");
});
