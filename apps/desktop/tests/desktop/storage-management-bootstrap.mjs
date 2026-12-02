import { app, dialog } from "electron";
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
const home = process.env.YOMNI_STORAGE_TEST_HOME;
if (!home) throw new Error("Missing isolated test home");
if (process.defaultApp)
  throw new Error("Launch the storage fixture as a packaged Electron app");
// The stock macOS Electron bundle can retain its unpackaged identity.
if (!app.isPackaged) Object.defineProperty(app, "isPackaged", { value: true });
mkdirSync(home, { recursive: true });
const errors = join(home, "main-process-errors.log");
writeFileSync(errors, "", { flag: "a" });
const record = (error) => appendFileSync(errors, `${error?.stack ?? error}\n`);
process.on("uncaughtException", record);
process.on("unhandledRejection", record);
// Fail the isolated harness instead of leaving a native error dialog on the user's desktop.
dialog.showErrorBox = (title, content) => record(`${title}: ${content}`);
app.setPath("home", home);
delete process.env.YOMNI_DATA_DIR;
delete process.env.YOMNI_TEST_DATA;
app.relaunch = () =>
  writeFileSync(join(home, "relaunch-requested"), "requested");
await import("../../out/main/index.js");
