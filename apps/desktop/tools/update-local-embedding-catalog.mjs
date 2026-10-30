import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";

const target = new URL(
  "../resources/models/local-embedding-catalog.json",
  import.meta.url,
);
const current = JSON.parse(await readFile(target, "utf8"));
const version = process.argv[2] ?? current.version;
if (!/^\d+\.\d+\.\d+$/.test(version))
  throw new Error("Expected a FastEmbed release version");
const result = spawnSync(
  "uv",
  [
    "run",
    "--isolated",
    "--no-project",
    "--python",
    "3.12",
    "--with",
    `fastembed==${version}`,
    "--with",
    "socksio",
    "python",
    "-c",
    "import json; from fastembed import TextEmbedding; print(json.dumps(TextEmbedding.list_supported_models()))",
  ],
  { encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
);
if (result.status !== 0)
  throw new Error(
    result.stderr ||
      result.error?.message ||
      "Could not read FastEmbed catalog",
  );
const models = JSON.parse(result.stdout);
if (
  !Array.isArray(models) ||
  !models.length ||
  models.some((m) => !m.model || !m.dim)
) {
  throw new Error("Invalid FastEmbed catalog");
}
await writeFile(
  target,
  `${JSON.stringify({ runtime: "fastembed", version, models }, null, 2)}\n`,
);
console.log(
  `Saved ${models.length} text embedding models from FastEmbed ${version}`,
);
