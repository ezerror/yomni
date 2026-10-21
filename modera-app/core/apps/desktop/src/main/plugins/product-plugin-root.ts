import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { unpackBundledPlugins } from "./bundled-plugin-packages";

/** Shared by installation preparation and normal startup; never activates code. */
export async function prepareProductPluginRoot(options: {
  composition: string;
  packages: string;
  cache: string;
  hostVersion: string;
  verifyTreeOnLoad: boolean;
}): Promise<string> {
  const config = parse(await readFile(options.composition, "utf8"));
  const ids = Object.keys(config.profiles.default.plugins).filter(
    (id) => id !== "pal.find-skills",
  );
  return unpackBundledPlugins(
    options.packages,
    options.cache,
    options.hostVersion,
    ids,
    undefined,
    { verifyTreeOnLoad: options.verifyTreeOnLoad },
  );
}
