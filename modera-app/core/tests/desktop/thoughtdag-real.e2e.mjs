import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { readFile, mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { enableDefaultAgent } from "./agent-runtime.mjs";

if (!process.env.MODERA_REAL_KEY_FILE)
  throw new Error("MODERA_REAL_KEY_FILE is required");
const apiKey = (
  await readFile(process.env.MODERA_REAL_KEY_FILE, "utf8")
).trim();
if (!apiKey || apiKey.length > 500) throw new Error("Invalid key file");
const base = await mkdtemp(join(tmpdir(), "modera-thoughtdag-real-"));
const data = join(base, "profile"),
  project = join(base, "project");
await Promise.all([mkdir(data), mkdir(project)]);
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "ThoughtDAG real test",
        path: project,
        source: "builtin",
      },
    ],
  }),
);
let application;
const watchdog = setTimeout(() => {
  console.error("Real model test timed out");
  application?.process().kill();
  process.exit(1);
}, 150000);
watchdog.unref();
try {
  application = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
      MODERA_DEFAULT_CONFIG: resolve("core/config/default.yml"),
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await application.firstWindow({ timeout: 30000 });
  await expect(page.locator(".workspace")).toBeVisible();
  await enableDefaultAgent(application, page);
  const saved = await page.evaluate(
    (key) =>
      window.modera.models.saveProfile({
        name: "ThoughtDAG DeepSeek test",
        protocol: "openai-chat",
        baseUrl: "https://api.deepseek.com",
        defaultModel: "deepseek-chat",
        models: ["deepseek-chat"],
        apiKey: key,
      }),
    apiKey,
  );
  if (!saved?.hasApiKey) throw new Error("Model profile setup failed");
  await page.reload();
  await page
    .getByRole("button", { name: "ThoughtDAG real test", exact: true })
    .click();
  const nav = page.getByRole("navigation", { name: "工作台导航" });
  await expect(
    nav.getByRole("button", { name: "思维画布", exact: true }),
  ).toBeVisible();
  await nav.getByRole("button", { name: "思维画布", exact: true }).click();
  const reply = await application.evaluate(async ({ BrowserWindow }) => {
    const deadline = Date.now() + 20000;
    let view;
    while (Date.now() < deadline && !view) {
      for (const window of BrowserWindow.getAllWindows())
        for (const child of window.contentView.children) {
          if (
            child.getVisible() &&
            child.webContents?.getURL().startsWith("df-plugin-ui:")
          )
            view = child.webContents;
        }
      if (!view) await new Promise((done) => setTimeout(done, 100));
    }
    if (!view) throw new Error("ThoughtDAG view unavailable");
    return view.executeJavaScript(
      "fetch('/api/stream',{method:'POST',body:JSON.stringify({messages:[{role:'user',content:'Reply with exactly THOUGHTDAG_OK.'}]})}).then(async r=>({ok:r.ok,text:await r.text()}))",
    );
  });
  const chunks = reply.text
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)))
    .filter((frame) => typeof frame.text === "string")
    .map((frame) => frame.text);
  if (
    !reply.ok ||
    chunks.join("").trim() !== "THOUGHTDAG_OK" ||
    !reply.text.includes("data: [DONE]")
  )
    throw new Error(`Unexpected model response: ${reply.text.slice(0, 300)}`);
  console.log(
    `Real DeepSeek request through Modera ThoughtDAG bridge passed (${chunks.length} text chunks)`,
  );
} finally {
  await application?.close();
}
