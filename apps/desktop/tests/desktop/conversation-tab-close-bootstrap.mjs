import { ipcMain } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const register = ipcMain.handle.bind(ipcMain);
const marker = join(process.env.YOMNI_TEST_DATA, "fail-display.txt");
ipcMain.handle = (channel, handler) =>
  register(channel, (event, ...args) => {
    if (channel === "plugins:slot-call" && existsSync(marker)) {
      const packed = JSON.stringify(args[0]);
      if (
        packed.includes('"alias":"workflowQuery"') &&
        packed.includes('"method":"getForDisplay"') &&
        packed.includes(readFileSync(marker, "utf8"))
      ) {
        writeFileSync(marker + ".observed", "true");
        throw new Error(
          "Acceptance fixture: neighboring conversation cannot be loaded",
        );
      }
    }
    return handler(event, ...args);
  });
await import("./bootstrap.mjs");
