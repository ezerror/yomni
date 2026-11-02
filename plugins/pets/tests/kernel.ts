import { build } from "esbuild";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
/** Compile the public Kernel for Node's type-stripping runner; load pet code from its real built package. */
export async function kernelFixture(root: string) {
  const entry = join(root, "kernel.cjs");
  await build({
    stdin: {
      contents:
        'export { PluginRuntime } from "@anypal/plugin-host"; export { builtSource } from "./tools/test-fixtures/run-owner.ts";',
      resolveDir: fileURLToPath(new URL("../../../", import.meta.url)),
      loader: "ts",
    },
    outfile: entry,
    platform: "node",
    target: "node22",
    format: "cjs",
    bundle: true,
    logLevel: "silent",
  });
  return createRequire(import.meta.url)(entry) as {
    PluginRuntime: typeof import("@anypal/plugin-host").PluginRuntime;
    builtSource: typeof import("../../../tools/test-fixtures/run-owner.ts").builtSource;
  };
}
