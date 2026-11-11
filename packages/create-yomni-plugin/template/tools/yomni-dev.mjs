import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const args = process.argv.slice(2),
  index = args.indexOf("--host");
const workspace = index >= 0 ? args[index + 1] : (process.env.YOMNI_HOST_WORKSPACE ?? process.env.PAL_HOST_WORKSPACE);
if (!workspace || workspace.startsWith("--"))
  throw new Error("Pass --host <Yomni workspace> or set YOMNI_HOST_WORKSPACE before starting plugin development.");
const host = resolve(workspace);
if (index >= 0) args.splice(index, 2);
const require = createRequire(import.meta.url);
const { startPluginDev } = await import(
  pathToFileURL(
    resolve(dirname(require.resolve("@yomni/plugin-build")), "dev.mjs"),
  )
);
await startPluginDev(process.cwd(), host, { args });
