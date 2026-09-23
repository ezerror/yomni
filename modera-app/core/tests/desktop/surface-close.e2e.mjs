import { _electron as electron } from "@playwright/test";
import { build } from "esbuild";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "df-surface-close-"));
const artifacts = resolve("artifacts/desktop", `surface-close-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const bundle = await build({
  entryPoints: [
    "core/apps/desktop/src/main/plugin-surfaces/parent-listeners.ts",
  ],
  write: false,
  bundle: true,
  platform: "node",
  format: "iife",
  globalName: "SurfaceParent",
  external: ["electron"],
});
const helper = bundle.outputFiles[0].text;
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const result = await app.evaluate(
    async ({ BrowserWindow, WebContentsView }, helper) => {
      const { bindSurfaceParent } = new Function(
        helper + ";return SurfaceParent;",
      )();
      const parent = new BrowserWindow({ show: false });
      const contents = parent.webContents;
      const baseline =
        contents.listenerCount("did-start-navigation") +
        contents.listenerCount("render-process-gone");
      const guests = Array.from({ length: 24 }, () => new WebContentsView());
      let calls = 0;
      const failures = [];
      const onError = (error) => failures.push(String(error));
      process.on("uncaughtException", onError);
      try {
        for (const guest of guests) {
          parent.contentView.addChildView(guest);
          bindSurfaceParent(parent, guest.webContents, () => {
            calls++;
          });
        }
        const mountedListeners =
          contents.listenerCount("did-start-navigation") +
          contents.listenerCount("render-process-gone") -
          baseline;
        const finished = guests.map(
          (guest) =>
            new Promise((resolve) =>
              guest.webContents.once("destroyed", resolve),
            ),
        );
        parent.destroy();
        for (const guest of guests)
          if (!guest.webContents.isDestroyed()) guest.webContents.close();
        await Promise.all(finished);
        return {
          calls,
          failures,
          mountedListeners,
          destroyed: parent.isDestroyed(),
          listeners:
            contents.listenerCount("did-start-navigation") +
            contents.listenerCount("render-process-gone") -
            baseline,
        };
      } finally {
        process.removeListener("uncaughtException", onError);
      }
    },
    helper,
  );
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  assert.deepEqual(result, {
    calls: 24,
    failures: [],
    mountedListeners: 2,
    destroyed: true,
    listeners: 0,
  });
  console.log(
    "24-surface shared listeners and native window destruction passed",
    artifacts,
  );
} finally {
  await app?.close();
}
