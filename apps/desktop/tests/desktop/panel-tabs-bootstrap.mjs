import { app, BrowserWindow } from "electron";
import { join } from "node:path";
import { registerPanelMenu } from "../../src/main/plugin-surfaces/panel-menu.ts";

app.setPath(
  "userData",
  process.env.YOMNI_TEST_DATA ?? process.env.PAL_TEST_DATA,
);
void app.whenReady().then(async () => {
  registerPanelMenu();
  const parent = new BrowserWindow({
    width: 1100,
    height: 800,
    webPreferences: {
      preload: join(
        process.env.YOMNI_TEST_OUTPUT ?? process.env.PAL_TEST_OUTPUT,
        "preload/index.cjs",
      ),
      sandbox: true,
      contextIsolation: true,
    },
  });
  await parent.loadURL(
    "data:text/html,<body>Isolated panel menu acceptance</body>",
  );
});
