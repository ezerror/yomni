import { readdirSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { homedir } from "node:os";

function children(root: string, ...suffix: string[]) {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(root, entry.name, ...suffix));
  } catch {
    return [];
  }
}

/** Locations that a GUI process may miss because it did not inherit a shell PATH. */
export function toolchainDirs(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
) {
  const pathValue = Object.entries(env).find(
    ([key]) => key.toLowerCase() === "path",
  )?.[1];
  const npmPrefix = env.NPM_CONFIG_PREFIX ?? env.npm_config_prefix;
  const miseRoot = env.MISE_DATA_DIR ?? join(home, ".local", "share", "mise");
  const dirs = [
    ...(pathValue ?? "").split(delimiter),
    ...(env.VP_HOME ? [join(env.VP_HOME, "bin")] : []),
    ...(npmPrefix
      ? [
          join(npmPrefix, "bin"),
          ...(process.platform === "win32" ? [npmPrefix] : []),
        ]
      : []),
    ...(env.APPDATA ? [join(env.APPDATA, "npm")] : []),
    join(home, "AppData", "Roaming", "npm"),
    ...[
      ".local/bin",
      ".cargo/bin",
      ".bun/bin",
      ".volta/bin",
      ".asdf/shims",
      ".npm-global/bin",
      ".npm-packages/bin",
      ".deno/bin",
      ".pyenv/shims",
      ".nix-profile/bin",
      ".kimi-code/bin",
      ".opencode/bin",
      ".grok/bin",
      ".vite-plus/bin",
      "scoop/shims",
      "Library/pnpm",
    ].map((path) => join(home, path)),
    join(miseRoot, "shims"),
    join(home, ".mise", "shims"),
    ...children(join(miseRoot, "installs", "node"), "bin"),
    ...children(join(home, ".nvm", "versions", "node"), "bin"),
    ...children(
      join(home, ".local", "share", "fnm", "node-versions"),
      "installation",
      "bin",
    ),
    ...children(join(home, ".fnm", "node-versions"), "installation", "bin"),
    ...[
      env.FNM_DIR,
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, "fnm"),
      env.APPDATA && join(env.APPDATA, "fnm"),
    ]
      .filter((root): root is string => Boolean(root))
      .flatMap((root) => children(join(root, "node-versions"), "installation")),
    ...(process.platform === "win32"
      ? []
      : ["/opt/homebrew/bin", "/usr/local/bin"]),
  ];
  return [...new Set(dirs.filter((dir) => dir && isAbsolute(dir)))];
}

/** For a display catalog, scan each search directory once, off the main
 * thread. This only rules out absent names. The normal launcher still
 * validates files, shims and targets, in the original PATH order. */
export async function indexToolchain(env: NodeJS.ProcessEnv) {
  const dirs = toolchainDirs(env);
  const entries = await Promise.all(dirs.map(async dir => {
    try {
      return new Set((await readdir(dir)).map(name => name.toLowerCase()));
    } catch (error) {
      // A directory can allow lookup but not listing. Fall back to direct
      // file checks unless the directory itself is missing.
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? new Set<string>() : undefined;
    }
  }));
  return (command: string, extensions: readonly string[]) => {
    // Preserve short names and filesystem-specific Unicode equivalence.
    if (!/^[a-zA-Z0-9_.+-]+$/.test(command)) return dirs;
    const names = extensions.map(ext => command.toLowerCase() + ext);
    return dirs.filter((_, i) => {
      const files = entries[i];
      return !files || names.some(name => files.has(name));
    });
  };
}

export type ToolchainIndex = Awaited<ReturnType<typeof indexToolchain>>;
