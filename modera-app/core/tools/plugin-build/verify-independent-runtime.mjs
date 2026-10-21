import { readFile, writeFile, mkdir, cp } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";

if (!process.argv[2])
  throw new Error(
    "Usage: verify-independent-runtime.mjs <independent-result.json>",
  );
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const reportFile = resolve(process.argv[2]);
const report = JSON.parse(await readFile(reportFile, "utf8"));
if (!report.passed || !report.plugins.length)
  throw new Error("An all-passing independent build is required");
const evidence = join(dirname(reportFile), `runtime-${Date.now()}`);
await mkdir(evidence);
const harness = join(evidence, "host-loader.cjs");
await build({
  stdin: {
    contents: `export { localPluginSource } from ${JSON.stringify(join(root, "core/apps/desktop/src/main/plugins/local-plugin-source.ts"))};`,
    resolveDir: root,
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: harness,
  tsconfig: join(root, "tsconfig.json"),
  logLevel: "silent",
});
const { localPluginSource } = createRequire(import.meta.url)(harness);
const result = { passed: false, plugins: [] };
try {
  for (const plugin of report.plugins) {
    const target = join(report.consumer, "runtime-only", plugin.id);
    await mkdir(target, { recursive: true });
    const pkg = JSON.parse(
      await readFile(join(plugin.target, "package.json"), "utf8"),
    );
    for (const file of [
      pkg.pal.manifest,
      "dist",
      "package.json",
      "node_modules",
    ])
      await cp(join(plugin.target, file), join(target, file), {
        recursive: true,
      });
    const source = await localPluginSource(target);
    const module = await source.load();
    if (typeof module.activate !== "function")
      throw new Error("Missing activate: " + plugin.id);
    for (const [name, frontend] of Object.entries(
      source.manifest.frontends ?? {},
    )) {
      const resource = await source.readFrontend(name, frontend.entry);
      if (!resource.body.length)
        throw new Error("Missing frontend: " + plugin.id);
    }
    result.plugins.push({ id: plugin.id, runtime: target });
  }
  result.passed = true;
} catch (error) {
  result.error = String(error.stack ?? error);
  process.exitCode = 1;
} finally {
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  process.stdout.write(
    `Independent artifact host loading ${result.passed ? "passed" : "failed"}: ${evidence}\n`,
  );
}
