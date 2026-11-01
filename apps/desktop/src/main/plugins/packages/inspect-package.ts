import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import {
  parsePluginNpmPackage,
  parsePluginPackage,
  parsePluginPackagePath,
} from "@anypal/plugin-host";
import type { ValidatedPluginPackage } from "@anypal/contracts";

const MAX_METADATA_BYTES = 2 * 1024 * 1024;

function inside(root: string, target: string): void {
  const path = relative(root, target);
  if (
    !path ||
    path === ".." ||
    path.startsWith("..\\") ||
    path.startsWith("../") ||
    isAbsolute(path)
  )
    throw new Error("PAL package resource escapes its installation root");
}

/** Resolves only existing regular files inside this package, including link targets. */
async function resource(root: string, path: string): Promise<string> {
  const target = await realpath(join(root, parsePluginPackagePath(path)));
  inside(root, target);
  if (!(await stat(target)).isFile())
    throw new Error("PAL package resource must be a regular file");
  return target;
}

async function json(root: string, path: string): Promise<unknown> {
  const target = await resource(root, path);
  const handle = await open(target, "r");
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > MAX_METADATA_BYTES)
      throw new Error("PAL package metadata exceeds its size limit");
    // A fixed buffer also bounds a file which grows after stat().
    const buffer = Buffer.alloc(MAX_METADATA_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const read = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      );
      if (!read.bytesRead) break;
      offset += read.bytesRead;
    }
    if (offset > MAX_METADATA_BYTES)
      throw new Error("PAL package metadata exceeds its size limit");
    return JSON.parse(buffer.subarray(0, offset).toString("utf8"));
  } finally {
    await handle.close();
  }
}

/** Inspect staged npm contents without resolving imports or executing plugin code. */
export async function inspectPluginPackage(
  directory: string,
  options: { validateResources?: boolean } = {},
): Promise<ValidatedPluginPackage> {
  const root = await realpath(directory);
  const packageInput = await json(root, "./package.json");
  const pkg = parsePluginNpmPackage(packageInput);
  const declarationInput = await json(root, pkg.pal.manifest);
  const inspected = parsePluginPackage(packageInput, declarationInput);
  if (options.validateResources === false) return inspected;
  if (pkg.pal.runtime === "node") await resource(root, inspected.manifest.main);
  for (const frontend of Object.values(inspected.manifest.frontends ?? {}))
    await resource(root, "./" + frontend.root + "/" + frontend.entry);
  for (const renderer of Object.values(inspected.manifest.hostRenderers ?? {}))
    await resource(root, "./" + renderer.root + "/" + renderer.entry);
  return inspected;
}
