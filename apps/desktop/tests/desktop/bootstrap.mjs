import { app, ipcMain } from "electron";

// Isolate desktop acceptance data before importing the production entry point.
if (!(process.env.YOMNI_TEST_DATA))
  throw new Error("Missing isolated test data directory");
app.setPath(
  "userData",
  process.env.YOMNI_TEST_DATA,
);
// Opt-in fault injection belongs only to this isolated desktop test launcher.
const register = ipcMain.handle.bind(ipcMain);
const composerModeDelay = Number(process.env.YOMNI_TEST_COMPOSER_MODE_DELAY_MS ?? 0);
const quotaRefreshDelay = Number(process.env.YOMNI_TEST_QUOTA_REFRESH_DELAY_MS ?? 0);
let closePending = false;
if (
  (process.env.YOMNI_TEST_CLOSE_DIALOG) ===
  "1"
) {
  ipcMain.on("yomni-test:request-close", (event) => {
    closePending = true;
    event.sender.send("desktop-shell:close-request");
  });
}
const closeHandler =
  (channel, handler) =>
  (event, ...args) => {
    if (
      (process.env.YOMNI_TEST_CLOSE_DIALOG ??
        process.env.YOMNI_TEST_CLOSE_DIALOG) === "1"
    ) {
      if (channel === "desktop-shell:close-state")
        return { open: closePending, tray: true };
      if (channel === "desktop-shell:close-choice") {
        closePending = false;
        if (args[0] === "exit") app.quit();
        return;
      }
    }
    const request = args[0];
    const slot = request?.request;
    const service = slot?.operation === "service" ? slot.request : undefined;
    if (
      quotaRefreshDelay > 0 &&
      channel === "plugins:slot-call" &&
      request?.slot === "yomni.app-shell.status-bar.start" &&
      service?.operation === "call" &&
      service.alias === "connectionOperations" &&
      service.method === "inspect"
    ) {
      return Promise.resolve(handler(event, ...args)).then(async (result) => {
        await new Promise((resolve) => setTimeout(resolve, quotaRefreshDelay));
        return result;
      });
    }
    if (
      composerModeDelay > 0 &&
      channel === "plugins:ui-request" &&
      (request?.id === "yomni.workflow.toggle" ||
        request?.id === "yomni.knowledge.conversation-selection")
    ) {
      return Promise.resolve(handler(event, ...args)).then(async (result) => {
        await new Promise((resolve) => setTimeout(resolve, composerModeDelay));
        return result;
      });
    }
    return handler(event, ...args);
  };
ipcMain.handle = (channel, handler) =>
  register(channel, closeHandler(channel, handler));
if (
  (process.env.YOMNI_TEST_CONVERSATION_FAULTS ??
    process.env.YOMNI_TEST_CONVERSATION_FAULTS) === "1"
) {
  let failNext = false;
  ipcMain.on("yomni-test:fail-conversation-list", () => {
    failNext = true;
  });
  ipcMain.on("yomni-test:recover-conversation-list", () => {
    failNext = false;
  });
  ipcMain.handle = (channel, handler) =>
    register(channel, (event, ...args) => {
      if (channel === "conversations:list" && failNext) {
        throw new Error(
          "Service call timed out: yomni.app-conversations.catalog",
        );
      }
      return closeHandler(channel, handler)(event, ...args);
    });
}
await import("../../out/main/index.js");
