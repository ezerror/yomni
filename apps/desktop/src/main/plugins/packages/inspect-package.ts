import { open, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import {
  parsePluginNpmPackage,
  parsePluginPackage,
  parsePluginPackagePath,
} from "@yomni/plugin-host";
import type { ValidatedPluginPackage } from "@yomni/contracts";

function inside(root: string, target: string): void {
  const path = relative(root, target);
  if (
    !path ||
    path === ".." ||
    path.startsWith("..\\") ||
    path.startsWith("../") ||
    isAbsolute(path)
  )
    throw new Error("Yomni package resource escapes its installation root");
}

/** Resolves only existing regular files inside this package, including link targets. */
async function resource(root: string, path: string): Promise<string> {
  const target = await realpath(join(root, parsePluginPackagePath(path)));
  inside(root, target);
  if (!(await stat(target)).isFile())
    throw new Error("Yomni package resource must be a regular file");
  return target;
}

async function json(
  root: string,
  path: string,
  archive: boolean | undefined,
): Promise<unknown> {
  const target = await resource(root, path);
  // Electron reads an archive entry directly with readFile; open extracts it.
  if (archive) return JSON.parse(await readFile(target, "utf8"));
  const handle = await open(target, "r");
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile())
      throw new Error("Yomni package metadata must be a regular file");
    return JSON.parse(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}

/** Inspect staged npm contents without resolving imports or executing plugin code. */
export async function inspectPluginPackage(
  directory: string,
  options: { validateResources?: boolean; archive?: boolean } = {},
): Promise<ValidatedPluginPackage> {
  const root = await realpath(directory);
  return inspectPluginPackageFiles(
    (path) => json(root, path, options.archive),
    (path) => resource(root, path),
    options,
  );
}

/** Use the same declaration and resource checks for a disk or archive package. */
export async function inspectPluginPackageFiles(
  readJson: (path: string) => Promise<unknown>,
  requireFile: (path: string) => Promise<unknown>,
  options: { validateResources?: boolean } = {},
): Promise<ValidatedPluginPackage> {
  const packageInput = await readJson("./package.json");
  const pkg = parsePluginNpmPackage(packageInput);
  const declarationInput = await readJson(pkg.yomni.manifest);
  const inspected = parsePluginPackage(packageInput, declarationInput);
  if (options.validateResources === false) return inspected;
  if (pkg.yomni.runtime === "node")
    await requireFile(parsePluginPackagePath(inspected.manifest.main));
  for (const frontend of Object.values(inspected.manifest.frontends ?? {}))
    await requireFile(
      parsePluginPackagePath("./" + frontend.root + "/" + frontend.entry),
    );
  for (const renderer of Object.values(inspected.manifest.hostRenderers ?? {}))
    await requireFile(
      parsePluginPackagePath("./" + renderer.root + "/" + renderer.entry),
    );
  return inspected;
}
