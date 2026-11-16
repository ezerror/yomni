import { app } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const home = process.env.YOMNI_STORAGE_TEST_HOME;
if (!home) throw new Error("Missing isolated test home");
mkdirSync(home, { recursive: true });
app.setPath("home", home);
delete process.env.YOMNI_DATA_DIR;
delete process.env.YOMNI_TEST_DATA;
app.relaunch = () =>
  writeFileSync(join(home, "relaunch-requested"), "requested");
await import("../../out/main/index.js");
