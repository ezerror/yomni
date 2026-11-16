import { prepareAccount, nativeServiceCall } from "./native-services.mjs";
/** Explicitly approve the known fixture provider through the real production trust flow. */
export async function enableDefaultAgent(application, page) {
  await prepareAccount(page);
  const catalog = await nativeServiceCall(page, "pluginCatalog", "list", {});
  if (
    catalog.plugins.some(
      (p) => p.manifest.id === "yomni.default-agent" && p.effectiveEnabled,
    )
  )
    return;
  await application.evaluate(({ dialog }) => {
    globalThis.__agentOriginalDialog = dialog.showMessageBox;
    dialog.showMessageBox = async (options) =>
      options.message?.includes("Default Agent")
        ? { response: 1, checkboxChecked: false }
        : globalThis.__agentOriginalDialog(options);
  });
  try {
    const ticket = await nativeServiceCall(
      page,
      "pluginManagement",
      "prepareEnable",
      { id: "yomni.default-agent", enabled: true },
    );
    await nativeServiceCall(page, "pluginManagement", "setEnabled", {
      id: "yomni.default-agent",
      enabled: true,
      token: ticket.token,
    });
  } finally {
    await application.evaluate(({ dialog }) => {
      dialog.showMessageBox = globalThis.__agentOriginalDialog;
      delete globalThis.__agentOriginalDialog;
    });
  }
}
