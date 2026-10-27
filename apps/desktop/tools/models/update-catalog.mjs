import { readFile, mkdir, writeFile, rename, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

// Share the product parser so release snapshots and user refreshes agree.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const parser = await transform(
  await readFile(
    resolve(root, "../../packages/model-catalog/src/catalog-parser.ts"),
    "utf8",
  ),
  { loader: "ts", format: "esm" },
);
const { parseModelCatalog, MODEL_CATALOG_URL } = await import(
  `data:text/javascript;base64,${Buffer.from(parser.code).toString("base64")}`
);
const source = MODEL_CATALOG_URL;
const response = await fetch(source, { signal: AbortSignal.timeout(30_000) });
if (!response.ok)
  throw new Error(`Catalog refresh failed: HTTP ${response.status}`);
const models = parseModelCatalog(await response.json());
const output = resolve(root, "resources/models/catalog.json");
await mkdir(dirname(output), { recursive: true });
const temporary = `${output}.${process.pid}.tmp`;
try {
  await writeFile(
    temporary,
    JSON.stringify(
      { source, updatedAt: new Date().toISOString(), models },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
  await rename(temporary, output);
} finally {
  await unlink(temporary).catch(() => {});
}
console.log(`Updated models.dev snapshot: ${models.length} models`);
