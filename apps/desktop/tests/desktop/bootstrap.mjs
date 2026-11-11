import { app, ipcMain } from "electron";

// Isolate desktop acceptance data before importing the production entry point.
if (!(process.env.YOMNI_TEST_DATA ?? process.env.PAL_TEST_DATA))
  throw new Error("Missing isolated test data directory");
app.setPath(
  "userData",
  process.env.YOMNI_TEST_DATA ?? process.env.PAL_TEST_DATA,
);
// Opt-in fault injection belongs only to this isolated desktop test launcher.
const register = ipcMain.handle.bind(ipcMain);
let closePending = false;
if (
  (process.env.YOMNI_TEST_CLOSE_DIALOG ?? process.env.PAL_TEST_CLOSE_DIALOG) ===
  "1"
) {
  ipcMain.on("pal-test:request-close", (event) => {
    closePending = true;
    event.sender.send("desktop-shell:close-request");
  });
}
const closeHandler =
  (channel, handler) =>
  (event, ...args) => {
    if (
      (process.env.YOMNI_TEST_CLOSE_DIALOG ??
        process.env.PAL_TEST_CLOSE_DIALOG) === "1"
    ) {
      if (channel === "desktop-shell:close-state")
        return { open: closePending, tray: true };
      if (channel === "desktop-shell:close-choice") {
        closePending = false;
        if (args[0] === "exit") app.quit();
        return;
      }
    }
    return handler(event, ...args);
  };
ipcMain.handle = (channel, handler) =>
  register(channel, closeHandler(channel, handler));
if (
  (process.env.YOMNI_TEST_CONVERSATION_FAULTS ??
    process.env.PAL_TEST_CONVERSATION_FAULTS) === "1"
) {
  let failNext = false;
  ipcMain.on("pal-test:fail-conversation-list", () => {
    failNext = true;
  });
  ipcMain.on("pal-test:recover-conversation-list", () => {
    failNext = false;
  });
  ipcMain.handle = (channel, handler) =>
    register(channel, (event, ...args) => {
      if (channel === "conversations:list" && failNext) {
        throw new Error(
          "Service call timed out: pal.app-conversations.catalog",
        );
      }
      return closeHandler(channel, handler)(event, ...args);
    });
}
await import("../../out/main/index.js");
