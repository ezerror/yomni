import { app, ipcMain } from "electron";

// Isolate desktop acceptance data before importing the production entry point.
if (!process.env.PAL_TEST_DATA)
  throw new Error("Missing isolated test data directory");
app.setPath("userData", process.env.PAL_TEST_DATA);
// Opt-in fault injection belongs only to this isolated desktop test launcher.
const register = ipcMain.handle.bind(ipcMain);
if (process.env.PAL_TEST_CONVERSATION_FAULTS === "1") {
  let failNext = false;
  ipcMain.on("pal-test:fail-conversation-list", () => {
    failNext = true;
  });
  ipcMain.on("pal-test:recover-conversation-list", () => { failNext = false; });
  ipcMain.handle = (channel, handler) =>
    register(channel, (event, ...args) => {
      if (channel === "conversations:list" && failNext) {
          throw new Error(
          "Service call timed out: pal.app-conversations.catalog",
        );
      }
      return handler(event, ...args);
    });
}
await import("../../out/main/index.js");
