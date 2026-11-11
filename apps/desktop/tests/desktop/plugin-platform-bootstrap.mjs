import { app } from "electron";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
if (!(process.env.YOMNI_TEST_DATA ?? process.env.PAL_TEST_DATA))
  throw new Error("Use an isolated profile for plugin-platform acceptance");
app.setPath(
  "userData",
  process.env.YOMNI_TEST_DATA ?? process.env.PAL_TEST_DATA,
);
const trace = (value) =>
  appendFileSync(
    join(
      process.env.YOMNI_TEST_DATA ?? process.env.PAL_TEST_DATA,
      "shutdown-events.log",
    ),
    `${new Date().toISOString()} ${value}\n`,
  );
for (const event of ["before-quit", "will-quit", "window-all-closed", "quit"])
  app.on(event, () => trace(event));
app.on("browser-window-created", (_event, window) => {
  const id = window.id;
  trace(`window-created ${id} ${new Error().stack}`);
  window.webContents.on("did-finish-load", () =>
    trace(`window-loaded ${id} ${window.webContents.getURL()}`),
  );
  window.on("close", (event) => {
    trace(`window-close ${id} ${window.webContents.getURL()}`);
    queueMicrotask(() =>
      trace(`window-close-prevented ${id} ${event.defaultPrevented}`),
    );
  });
  window.on("closed", () => trace(`window-closed ${id}`));
  window.webContents.on("will-prevent-unload", () => trace("prevent-unload"));
});
app.on("web-contents-created", (_event, contents) =>
  contents.on("will-prevent-unload", () =>
    trace(`web-prevent-unload ${contents.id}`),
  ),
);
await import("../../out/main/index.js");
