import { basename, dirname, join, resolve } from "node:path";

/** Native runtime and plugin-platform paths for one profile; business owners use plugin storage. */
export function profilePaths(
  root: string,
  runtime: "electron" | "electron-dev" = "electron",
) {
  const profile = resolve(root);
  const data = join(profile, "data");
  const plugins = join(data, "plugins");
  return {
    root: profile,
    electron: join(profile, "runtime", runtime),
    settings: join(data, "settings"),
    state: join(data, "state"),
    plugins,
    pluginStorage: join(plugins, "storage"),
    pluginSecrets: join(plugins, "secrets"),
    pluginMarket: join(plugins, "market"),
    pluginRevisions: join(plugins, "revisions"),
    browserExtensions: join(plugins, "browser-extensions"),
    logs: join(profile, "logs"),
  };
}

/** Resolve Yomni-owned paths from the configured Electron userData directory. */
export function profilePathsFromElectron(userData: string) {
  return profilePaths(
    dirname(dirname(userData)),
    basename(userData) === "electron-dev" ? "electron-dev" : "electron",
  );
}
