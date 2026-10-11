import { expect, it } from "vitest";
import { resolve } from "node:path";
import {
  distributionPaths,
  pluginDirectoryArgument,
} from "../apps/desktop/src/main/plugins/distribution-paths";
it.each([true, false])(
  "uses the unpacked bundled directory (packaged=%s)",
  (packaged) => {
    const cache = resolve("data/bundled-plugins/hash");
    const paths = distributionPaths(
      packaged,
      resolve("resources"),
      resolve("out/main"),
      "",
      undefined,
      cache,
    );
    expect(paths.pluginDirectories).toEqual([cache]);
  },
);
it("accepts a startup plugin directory and rejects a missing value", () => {
  expect(pluginDirectoryArgument(["--plugins-dir", "custom plugins"])).toBe(
    "custom plugins",
  );
  expect(pluginDirectoryArgument([])).toBeUndefined();
  expect(() => pluginDirectoryArgument(["--plugins-dir"])).toThrow(
    "requires a directory",
  );
  expect(() => pluginDirectoryArgument(["--plugins-dir", "--debug"])).toThrow(
    "requires a directory",
  );
});
it("boots the development host without any external plugin directory", () => {
  const paths = distributionPaths(
    false,
    resolve("unused"),
    resolve("out/main"),
    "",
  );
  expect(paths.pluginDirectories).toEqual([]);
  expect(paths.defaultComposition).toBeUndefined();
});
it("uses a first-party development default without overriding packaged resources", () => {
  const selected = resolve("core/config/default.yml");
  expect(
    distributionPaths(
      false,
      resolve("unused"),
      resolve("out/main"),
      "",
      selected,
    ).defaultComposition,
  ).toBe(selected);
  expect(
    distributionPaths(
      true,
      resolve("release/resources"),
      resolve("out/main"),
      "",
      selected,
    ).defaultComposition,
  ).toBe(resolve("release/resources/config/default.yml"));
});
it("uses self-contained packaged resources by default", () => {
  const paths = distributionPaths(
    true,
    resolve("release/resources"),
    resolve("out/main"),
    "",
  );
  expect(paths.pluginDirectories).toEqual([
    resolve("release/resources/plugins"),
  ]);
  expect(paths.defaultComposition).toBe(
    resolve("release/resources/config/default.yml"),
  );
});
it.each([true, false])(
  "loads an explicitly selected external plugin directory (packaged=%s)",
  (packaged) => {
    const paths = distributionPaths(
      packaged,
      resolve("resources"),
      resolve("out/main"),
      "custom plugins",
    );
    expect(paths.pluginDirectories).toEqual([
      ...(packaged ? [resolve("resources/plugins")] : []),
      resolve("custom plugins"),
    ]);
  },
);
