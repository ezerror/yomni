import { tmpdir } from "node:os";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  rm,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { workbenchPage } from "./native-services.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const source = process.env.YOMNI_SWITCH_RECORDS;
if (!source)
  throw Error(
    "Set YOMNI_SWITCH_RECORDS to a local Yomni records directory containing four imported Codex sessions",
  );
const artifacts = await mkdtemp(join(tmpdir(), "conversation-switch-"));
const profile = join(artifacts, "profile");
const configPath = join(artifacts, "config.yml");
await mkdir(profile, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));

const records = join(
  profile,
  "data/plugins/storage/yomni.conversations/records",
);
await mkdir(records, { recursive: true });
const ids = [];
// Optionally replay the same session sizes across builds without logging IDs.
const sizes = process.env.YOMNI_SWITCH_SIZES?.split(",").map(Number);

let app, page;
try {
  for (const name of await readdir(source)) {
    if (!name.endsWith(".jsonl")) continue;
    const raw = await readFile(join(source, name), "utf8");

    const row = JSON.parse(raw.split("\n", 1)[0]);
    const messages = row.action?.value?.initial?.messages;
    if (
      !messages?.length ||
      (sizes && !sizes.includes(messages.length)) ||
      !messages.every((m) => m.id.includes("codex")) ||
      !messages.some((m) => m.role === "tool")
    )
      continue;
    const id = crypto.randomUUID();
    row.action.value = {
      id,
      title: "Replay " + ids.length,
      initial: { messages },
    };
    ids.push(id);
    console.log(messages.length, JSON.stringify(messages).length);
    const file = join(records, id + ".jsonl");

    await writeFile(file, JSON.stringify(row) + "\n");
    if (ids.length === 4) break;
  }
  expect(ids.length).toBe(4);
  const plugins =
    process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env: {
      ...process.env,
      YOMNI_TEST_DATA: profile,
      YOMNI_DATA_DIR: profile,
      YOMNI_DEFAULT_CONFIG: configPath,
      YOMNI_PLUGINS_DIR: plugins,
      YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
      ELECTRON_RENDERER_URL: "",
    },
    timeout: 60000,
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(15000);

  await page.context().setOffline(true);
  const selector = (id) => '.app-sidebar [data-sidebar-session="' + id + '"]';
  await page
    .locator(selector(ids[3]))
    .filter({ visible: true })
    .last()
    .waitFor();

  const cdp = await page.context().newCDPSession(page);
  const measure = async (order) => {
    await page.waitForTimeout(450);
    const result = page.evaluate(
      async ({ ids, order }) => {
        const start = await new Promise((resolve) => {
          let remaining = order.length;
          function click(e) {
            if (--remaining === 0) {
              document.removeEventListener("click", click, true);
              resolve(e.timeStamp);
            }
          }
          document.addEventListener("click", click, true);
        });
        const id = ids[order.at(-1)];
        for (;;) {
          await new Promise(requestAnimationFrame);
          const pane = document.querySelector(
            '[data-conversation-visible="true"][data-conversation-id="' +
              id +
              '"]',
          );
          const viewport = pane?.querySelector(".messages");
          const bounds = viewport?.getBoundingClientRect();
          if (
            bounds &&
            [...viewport.querySelectorAll("[data-message-id]")].some((el) => {
              const r = el.getBoundingClientRect();
              return (
                r.height &&
                r.bottom > bounds.top &&
                r.top < bounds.bottom &&
                el.checkVisibility({ visibilityProperty: true }) &&
                el.innerText.trim()
              );
            })
          ) {
            const ready = Math.round(performance.now() - start);
            await new Promise(requestAnimationFrame);
            return [ready, Math.round(performance.now() - start)];
          }
          if (performance.now() - start > 8000)
            throw Error("No visible messages");
        }
      },
      { ids, order },
    );
    for (const i of order)
      await page
        .locator(selector(ids[i]))
        .filter({ visible: true })
        .last()
        .click();
    const [ready, frame] = await result;
    console.log(order.join(","), ready, frame);
    return frame;
  };
  console.log("session, visible viewport (ms), next frame (ms)");
  const warm = [];
  for (let n = 0; n < 24; n++) {
    const ms = await measure([n % 4]);
    if (n >= 4) warm.push(ms);
  }
  warm.sort((a, b) => a - b);
  console.log({ median: (warm[9] + warm[10]) / 2, p95: warm[18] });
  await cdp.send("HeapProfiler.collectGarbage");
  console.log(
    "heap MiB",
    Math.round((await cdp.send("Runtime.getHeapUsage")).usedSize / 1048576),
    await cdp.send("Memory.getDOMCounters"),
  );
  for (let n = 0; n < 10; n++) await measure([n % 2]);
  await measure([0, 2, 3]);
  await page.waitForTimeout(500);
  await expect(
    page.locator('[data-conversation-visible="true"]'),
  ).toHaveAttribute("data-conversation-id", ids[3]);
} finally {
  try {
    await app?.close();
  } finally {
    await rm(artifacts, { recursive: true, force: true, maxRetries: 5 });
  }
}
