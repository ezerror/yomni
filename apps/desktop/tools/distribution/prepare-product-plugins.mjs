import { readFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { stageBundledPlugins } from "./bundled-product.mjs";

const root = resolve("artifacts");
await mkdir(root, { recursive: true });
const staging = await mkdtemp(join(root, "product-plugins-"));
try {
  const config = parse(
    await readFile(
      (process.env.YOMNI_DEFAULT_CONFIG ?? process.env.PAL_DEFAULT_CONFIG) ||
        "config/default.yml",
      "utf8",
    ),
  );
  const host = JSON.parse(await readFile("package.json", "utf8"));
  await stageBundledPlugins(
    resolve("plugin-packages"),
    config,
    staging,
    host.version,
    join(root, "bundled-plugins"),
  );
  const destination = join(root, "product-plugins");
  await rm(destination, { recursive: true, force: true });
  await rename(staging, destination);
} finally {
  await rm(staging, { recursive: true, force: true });
}
