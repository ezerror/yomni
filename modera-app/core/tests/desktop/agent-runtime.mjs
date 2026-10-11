/** Explicitly approve the known fixture provider through the real production trust flow. */
export async function enableDefaultAgent(application, page) {
  await application.evaluate(({ dialog }) => {
    globalThis.__agentOriginalDialog = dialog.showMessageBox;
    dialog.showMessageBox = async (options) =>
      options.message?.includes("Default Agent")
        ? { response: 1, checkboxChecked: false }
        : globalThis.__agentOriginalDialog(options);
  });
  try {
    await page.waitForFunction(() => !!window.modera?.plugins);
    await page.evaluate(async () => {
      const ticket = await window.modera.plugins.prepareEnable(
        "modera.default-agent",
        null,
        true,
      );
      await window.modera.plugins.setEnabled(
        "modera.default-agent",
        null,
        true,
        ticket.value.token,
      );
    });
  } finally {
    await application.evaluate(({ dialog }) => {
      dialog.showMessageBox = globalThis.__agentOriginalDialog;
      delete globalThis.__agentOriginalDialog;
    });
  }
}
