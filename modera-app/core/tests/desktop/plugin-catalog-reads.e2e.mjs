import { _electron as electron, expect } from "@playwright/test";
import { createTestRenderer } from "./dev-renderer.mjs";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "pal-catalog-read-"));
const artifacts = resolve(
  "artifacts/desktop/plugin-catalog-reads",
  String(Date.now()),
);
await mkdir(artifacts, { recursive: true });
let app, page;
let logs = "";
const renderer = await createTestRenderer(data);
try {
  assert(renderer, "This regression imports the actual development UI reader");
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: renderer.resolvedUrls.local[0],
    },
  });
  app.process().stdout.on("data", (b) => {
    logs += b;
  });
  app.process().stderr.on("data", (b) => {
    logs += b;
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera);
  if (
    await page.evaluate(
      async () => (await window.modera.userAccounts.session()).setupRequired,
    )
  )
    await page.evaluate(
      (password) =>
        window.modera.userAccounts.setup({
          username: "catalog",
          displayName: "Catalog",
          password,
        }),
      randomUUID(),
    );
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows()) {
          if (
            await candidate
              .locator(".workspace")
              .isVisible()
              .catch(() => false)
          ) {
            page = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 60000 },
    )
    .toBe(true);
  const metrics = await page.evaluate(async () => {
    const { readPluginCatalog, createPluginCatalogReader } =
      await import("/src/app/plugin-catalog.ts");
    let calls = 0;
    const reader = createPluginCatalogReader((...args) => {
      calls++;
      return window.modera.plugins.list(...args);
    });
    const start = performance.now();
    await Promise.all(Array.from({ length: 12 }, () => reader.read(null)));
    const missMs = performance.now() - start;
    await readPluginCatalog(null);
    const warmMs = [];
    for (let i = 0; i < 30; i++) {
      const start = performance.now();
      await Promise.all(
        Array.from({ length: 12 }, () => readPluginCatalog(null)),
      );
      warmMs.push(performance.now() - start);
    }
    const startRescan = performance.now();
    await readPluginCatalog(null, undefined, { refresh: true });
    return {
      missMs,
      calls,
      warmMs,
      explicitRescanMs: performance.now() - startRescan,
    };
  });
  const sorted = [...metrics.warmMs].sort((a, b) => a - b);
  metrics.warmP95Ms = sorted[Math.floor((sorted.length - 1) * 0.95)];
  assert.equal(metrics.calls, 1, "Concurrent UI readers must share one IPC");
  assert(
    metrics.warmP95Ms < 10,
    `Warm UI catalog P95 exceeds 10ms: ${metrics.warmP95Ms}`,
  );
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "pal.terminal",
      null,
      true,
    );
    if (!ticket.ok) throw new Error(JSON.stringify(ticket));
    await window.modera.plugins.setEnabled(
      "pal.terminal",
      null,
      true,
      ticket.value.token,
    );
  });
  const enabled = () =>
    page.evaluate(async () => {
      const { readPluginCatalog } = await import("/src/app/plugin-catalog.ts");
      return (await readPluginCatalog(null)).plugins.find(
        (p) => p.manifest.id === "pal.terminal",
      )?.effectiveEnabled;
    });
  await expect.poll(enabled).toBe(true);
  await page.evaluate(() =>
    window.modera.plugins.setEnabled("pal.terminal", null, false),
  );
  await expect.poll(enabled).toBe(false);
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "pal.terminal",
      null,
      true,
    );
    if (!ticket.ok) throw new Error(JSON.stringify(ticket));
    await window.modera.plugins.setEnabled(
      "pal.terminal",
      null,
      true,
      ticket.value.token,
    );
  });
  await expect.poll(enabled).toBe(true);
  await writeFile(
    join(artifacts, "metrics.json"),
    JSON.stringify(metrics, null, 2),
  );
  console.log(JSON.stringify(metrics));
  console.log(
    "UI catalog snapshot reads, one IPC per burst, explicit rescan and disable/re-enable invalidation passed.",
  );
} catch (error) {
  await writeFile(join(artifacts, "failure.log"), logs + "\n" + error.stack);
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app?.close();
  await renderer?.close();
  await rm(data, { recursive: true, force: true });
}
