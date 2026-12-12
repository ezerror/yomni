import { _electron, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = resolve(import.meta.dirname, "../..");
const evidence = join(
  desktop,
  "artifacts/desktop",
  "pull-request-" + Date.now(),
);
const profile = join(evidence, "profile"),
  repo = join(evidence, "project");
await mkdir(repo, { recursive: true });
await mkdir(profile);
const git = (...args) =>
  execFileSync("git", ["-C", repo, ...args], { windowsHide: true });
git("init", "-q");
git(
  "-c",
  "user.name=Fixture",
  "-c",
  "user.email=test@example.invalid",
  "commit",
  "-qm",
  "Fixture",
  "--allow-empty",
);
git("remote", "add", "origin", "https://github.com/example/fixture.git");
const marker = join(evidence, "state.txt");
await writeFile(marker, "open");
const bootstrap = join(evidence, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `
import { app, net } from "electron";
import { readFile } from "node:fs/promises";
app.setPath("userData", process.env.YOMNI_TEST_DATA);
const original = net.fetch.bind(net);
net.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? input.href);
  if(url.hostname !== "api.github.com" || !url.pathname.startsWith("/repos/example/fixture/")) return original(input, init);
  const merged = (await readFile(${JSON.stringify(marker)},"utf8")) === "merged";
  if(url.pathname.endsWith("/pulls/7")) return Response.json({state: merged ? "closed":"open", merged, mergeable:true, comments:0, review_comments:0, head:{sha:"a".repeat(40)}});
  if(url.pathname.endsWith("/reviews")) return Response.json([]);
  if(url.pathname.endsWith("/check-runs")) return Response.json({check_runs:[]});
  if(url.pathname.endsWith("/status")) return Response.json({state:"success"});
  return new Response("", {status:404});
};
await import(${JSON.stringify(pathToFileURL(join(desktop, "out/main/index.js")).href)});`,
);
const config = join(evidence, "config.yml");
await writeFile(
  config,
  (await readFile(join(desktop, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DEFAULT_CONFIG: config,
  YOMNI_TEST_DATA: profile,
  YOMNI_DATA_DIR: profile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
let app, page;
let diagnostics = "";
const call = (alias, method, input) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
async function launch() {
  app = await _electron.launch({ args: [bootstrap], cwd: desktop, env });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (part) => {
      diagnostics = (diagnostics + part).slice(-60000);
    });
  page = await workbenchPage(app);
  page.setDefaultTimeout(20000);
}
async function menu() {
  await page
    .getByRole("button", { name: /^(Project actions|项目操作)$/i })
    .and(page.locator(".yomni-capsule-button"))
    .last()
    .click();
}
try {
  await launch();
  await call("projectOperations", "importDirectory", {
    path: repo,
    displayName: "PR fixture",
  });
  const project = (await call("projects", "list", {})).items.find(
    (p) => p.name === "PR fixture",
  );
  await call("projectOperations", "select", { id: project.id });
  const session = await call("workflowWrite", "create", { args: [project.id] });
  await call("workflowWrite", "appendMessage", {
    args: [
      session.id,
      {
        id: randomUUID(),
        role: "user",
        content: "Watch the release fix",
        createdAt: new Date().toISOString(),
      },
      project.id,
    ],
  });
  await page.reload();
  await page
    .getByRole("button", { name: "Watch the release fix", exact: true })
    .first()
    .click();
  await menu();
  await page
    .getByRole("button", { name: /跟踪拉取请求|Follow pull request/ })
    .click();
  let dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("#7");
  await page.screenshot({
    path: join(evidence, "follow-light.png"),
    animations: "disabled",
  });
  await dialog.getByRole("textbox").press("Enter");
  await expect(dialog).toHaveCount(0, { timeout: 30000 });
  await expect(
    page.getByRole("button", { name: "example/fixture #7" }),
  ).toBeVisible();
  await app.close();
  app = undefined;
  await writeFile(marker, "merged");
  await launch();
  await expect
    .poll(
      async () =>
        (await call("notificationsQuery", "snapshot", {})).items.some(
          (item) =>
            item.title === "example/fixture #7" &&
            item.target?.sessionId === session.id &&
            /已合并|Merged/.test(item.body),
        ),
      { timeout: 90000 },
    )
    .toBe(true);
  await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 800, 720);
  await page
    .getByRole("button", { name: "Watch the release fix", exact: true })
    .first()
    .click();
  await menu();
  await page.getByRole("button", { name: "example/fixture #7" }).click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/已合并|Merged/)).toBeVisible();
  await page.screenshot({
    path: join(evidence, "merged-dark.png"),
    animations: "disabled",
  });
  await dialog
    .getByRole("button", { name: /移除跟踪|Remove subscription/ })
    .click();
  await expect(
    page.getByRole("button", { name: /跟踪拉取请求|Follow pull request/ }),
  ).toBeVisible();
  console.log("PASS", evidence);
} catch (error) {
  console.error(
    diagnostics
      .split(/\r?\n/)
      .filter((line) =>
        /yomni\.git|pull-request|declaration|invalid|activation/i.test(line),
      )
      .slice(-24)
      .join("\n"),
  );
  const catalog = await call("pluginCatalog", "list", {}).catch(() => null);
  const gitPlugin = catalog?.plugins?.find(
    (item) => item.manifest?.id === "yomni.git",
  );
  console.error(
    "Git plugin",
    gitPlugin &&
      Object.fromEntries(
        Object.entries(gitPlugin).filter(([key]) =>
          /error|status|state|enabled|reason/i.test(key),
        ),
      ),
  );
  console.error(
    "Plugin diagnostics",
    JSON.stringify(catalog?.diagnostics ?? []).slice(-1200),
  );
  console.error(
    "Evidence",
    evidence,
    (
      await page
        ?.locator("body")
        .innerText()
        .catch(() => "")
    )?.slice(-850),
  );
  await page
    ?.screenshot({ path: join(evidence, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app?.close();
}
