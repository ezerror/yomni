import { _electron as electron, expect } from "@playwright/test";
import { mkdir, mkdtemp, writeFile, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";
const { decodePackage, digest } = createRequire(import.meta.url)(
  "../../packages/plugin-build/dist/package-codec.cjs",
);
const evidence = await mkdtemp(resolve("artifacts/plugin-update-restart-"));
const profile = join(evidence, "profile"),
  bundled = join(evidence, "bundled"),
  shipped = join(bundled, "fixture");
await mkdir(join(shipped, "dist"), { recursive: true });
await mkdir(join(profile, "plugin-market"), { recursive: true });
const config = join(evidence, "defaults.yml");
await writeFile(
  config,
  "version: 1\nprofiles:\n  default:\n    plugins:\n      modera.websearch: { enabled: true }\n",
);
const manifest = (version) => ({
  id: "modera.websearch",
  name: "Update fixture",
  version,
  apiVersion: 1,
  main: "dist/index.cjs",
  permissions: ["storage.write"],
  config: { greeting: { type: "string", title: "Greeting", default: "hello" } },
});
const code = (version) =>
  `exports.activate=async context=>{ require('node:fs').writeFileSync(require('node:path').join(context.storagePath,'activated.txt'), '${version}'); return {}; };`;
await writeFile(
  join(shipped, "plugin.json"),
  JSON.stringify(manifest("1.0.0")),
);
await writeFile(join(shipped, "dist/index.cjs"), code("1.0.0"));
await writeFile(
  join(profile, "plugin-market/source.json"),
  JSON.stringify({ url: "", publicKey: "", autoUpdate: true }),
);
const env = {
  ...process.env,
  MODERA_TEST_DATA: profile,
  MODERA_PLUGINS_DIR: bundled,
  MODERA_TRUSTED_CORE_PLUGINS_DIR: bundled,
  MODERA_DEFAULT_CONFIG: config,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.MODERA_CONFIG;
delete env.MODERA_DATA_DIR;
let app,
  log = "";
const result = { passed: false, fixture: true };
async function launch() {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  app.process().stderr?.on("data", (value) => {
    log += value;
  });
  const page = await app.firstWindow();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  return page;
}
async function installed(page) {
  return page.evaluate(async () =>
    (
      await window.modera.plugins.list(
        (await window.modera.projects.list()).activeId,
      )
    ).plugins.find((item) => item.manifest.id === "modera.websearch"),
  );
}
try {
  const page = await launch();
  const before = await installed(page);
  assert.equal(before.manifest.version, "1.0.0");
  assert.equal(before.state, "active");
  const project = await page.evaluate(
    async () => (await window.modera.projects.list()).activeId,
  );
  const saved = await page.evaluate(async () =>
    window.modera.plugins.config("modera.websearch", null),
  );
  assert.equal(saved.ok, true);
  await page.evaluate(
    async ({ revision }) =>
      window.modera.plugins.saveConfig({
        id: "modera.websearch",
        projectId: null,
        revision,
        overrides: { greeting: "retained" },
      }),
    { revision: saved.value.revision },
  );
  await app.close();
  app = undefined;
  const compatibility = {
    minHostVersion: "0.1.0",
    maxHostVersion: "999999.0.0",
    platforms: ["any"],
  };
  const files = {
    "plugin.json": Buffer.from(JSON.stringify(manifest("2.0.0"))).toString(
      "base64",
    ),
    "dist/index.cjs": Buffer.from(code("2.0.0")).toString("base64"),
  };
  const bytes = gzipSync(JSON.stringify({ format: 1, compatibility, files }));
  const decoded = decodePackage(bytes),
    sha = digest(bytes),
    folder = join(profile, "plugin-market/packages/modera.websearch", sha);
  for (const [name, content] of Object.entries(decoded.files)) {
    const target = join(folder, name);
    await mkdir(resolve(target, ".."), { recursive: true });
    await writeFile(target, content);
  }
  const repository = "modera-ai/plugin-websearch";
  const record = {
    digest: sha,
    version: "2.0.0",
    installedAt: new Date().toISOString(),
    source: `github:${repository}`,
    repository,
    treeDigest: decoded.treeDigest,
  };
  await writeFile(
    join(profile, "plugin-market/pending.json"),
    JSON.stringify([
      {
        folder,
        record,
        automatic: true,
        entry: {
          manifest: decoded.manifest,
          repository,
          url: "https://github.com/modera-ai/plugin-websearch/releases/download/v2.0.0/fixture.moderax",
          bytes: bytes.length,
          sha256: sha,
          ...compatibility,
          notes: "Acceptance fixture",
        },
      },
    ]),
  );
  const afterPage = await launch();
  const after = await installed(afterPage);
  assert.equal(after.manifest.version, "2.0.0");
  assert.equal(after.state, "active");
  assert.equal(after.bundledVersion, "1.0.0");
  const values = await afterPage.evaluate(async () =>
    window.modera.plugins.config("modera.websearch", null),
  );
  assert.equal(values.value.values.greeting, "retained");
  assert.equal(
    await readFile(
      join(profile, "plugin-storage/modera.websearch/activated.txt"),
      "utf8",
    ),
    "2.0.0",
  );
  await afterPage.screenshot({ path: join(evidence, "updated.png") });
  result.before = before;
  result.after = after;
  result.passed = true;
} catch (cause) {
  result.error = String(cause.stack || cause);
  process.exitCode = 1;
} finally {
  await app?.close();
  await writeFile(join(evidence, "process.log"), log);
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(
    `Restart desktop ${result.passed ? "passed" : "failed"}: ${evidence}`,
  );
}
