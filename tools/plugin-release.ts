import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { inspectNpmTarball } from "../apps/desktop/src/main/plugins/packages/npm-tarball";
import { parseGithubPluginRelease } from "../apps/desktop/src/main/plugins/packages/github-catalog";

/** Prepare exactly the inspected tarball and metadata consumed by the generic GitHub market source. */
export async function preparePluginRelease(archive: string, output: string) {
  archive = resolve(archive);
  output = resolve(output);
  const bytes = await readFile(archive);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const staging = await mkdtemp(join(tmpdir(), "yomni-plugin-release-"));
  try {
    const inspected = await inspectNpmTarball(
      archive,
      sha256,
      join(staging, "package"),
    );
    const metadata = parseGithubPluginRelease({
      format: 1,
      package: inspected.package,
      declaration: inspected.declaration,
      asset: {
        name: basename(archive),
        sha256,
        bytes: bytes.length,
        integrity:
          "sha512-" + createHash("sha512").update(bytes).digest("base64"),
        platforms: ["any"],
      },
    });
    await mkdir(output, { recursive: true });
    if (archive !== join(output, metadata.asset.name))
      await cp(archive, join(output, metadata.asset.name));
    // manifest is derived during parsing and must not become a second source of package identity.
    const { manifest: _manifest, ...document } = metadata;
    await writeFile(
      join(output, "plugin-release.json"),
      JSON.stringify(document, null, 2) + "\n",
    );
    return {
      directory: output,
      id: inspected.manifest.id,
      version: inspected.package.version,
      ...metadata.asset,
    };
  } finally {
    const path = relative(tmpdir(), staging);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unsafe release staging cleanup");
    await rm(staging, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(import.meta.filename)
) {
  const [archive, output] = process.argv.slice(2);
  if (!archive || !output)
    throw new Error(
      "Usage: node --import tsx tools/plugin-release.ts <plugin.tgz> <output-directory>",
    );
  console.log(
    JSON.stringify(await preparePluginRelease(archive, output), null, 2),
  );
}
