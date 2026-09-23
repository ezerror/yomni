import { join, resolve } from "node:path";

export function pluginDirectoryArgument(
  args: readonly string[],
): string | undefined {
  const index = args.indexOf("--plugins-dir");
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--"))
    throw new Error("--plugins-dir requires a directory");
  return value;
}

/** External plugin roots are opt-in; packaged resources remain self-contained. */
export function distributionPaths(
  packaged: boolean,
  resources: string,
  mainDirectory: string,
  pluginsDirectory = pluginDirectoryArgument(process.argv) ??
    process.env.MODERA_PLUGINS_DIR,
  defaultConfig = process.env.MODERA_DEFAULT_CONFIG,
) {
  return {
    pluginDirectories: [
      ...(packaged ? [join(resources, "plugins")] : []),
      ...(pluginsDirectory ? [resolve(pluginsDirectory)] : []),
    ],
    ...(packaged
      ? { defaultComposition: join(resources, "config/default.yml") }
      : defaultConfig
        ? { defaultComposition: resolve(defaultConfig) }
        : pluginsDirectory
          ? { defaultComposition: resolve(mainDirectory, "../../core/config/default.yml") }
          : {}),
  };
}
