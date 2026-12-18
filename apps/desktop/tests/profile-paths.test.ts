import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  profilePaths,
  profilePathsFromElectron,
} from "../src/main/infrastructure/profile-paths";

describe("profile paths", () => {
  it("isolates Chromium and its instance lock while sharing installed plugin data", () => {
    const root = join(process.cwd(), "relocated profile");
    const installed = profilePaths(root);
    const dev = profilePaths(root, "electron-dev");
    expect(dev).toEqual({
      ...installed,
      electron: join(root, "runtime", "electron-dev"),
    });
    expect(profilePathsFromElectron(dev.electron)).toEqual(dev);
  });

  it("keeps native runtime and plugin-platform storage in the selected profile", () => {
    const root = join(process.cwd(), "example profile");
    const paths = profilePaths(root);
    expect(profilePathsFromElectron(paths.electron)).toEqual(paths);
    expect(paths).toEqual({
      root,
      electron: join(root, "runtime", "electron"),
      settings: join(root, "data", "settings"),
      state: join(root, "data", "state"),
      plugins: join(root, "data", "plugins"),
      pluginStorage: join(root, "data", "plugins", "storage"),
      pluginSecrets: join(root, "data", "plugins", "secrets"),
      pluginMarket: join(root, "data", "plugins", "market"),
      pluginRevisions: join(root, "data", "plugins", "revisions"),
      browserExtensions: join(root, "data", "plugins", "browser-extensions"),
      logs: join(root, "logs"),
    });
  });
});
