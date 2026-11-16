import { mkdirSync, mkdtempSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, isAbsolute } from "node:path";

function resolveUserDirectory(value, cwd) {
  if (!value?.trim() || value.startsWith("--"))
    throw new Error("--user-dir requires new or a directory path");
  if (value === "default")
    throw new Error(
      "--user-dir default was removed; run npm run dev without --user-dir",
    );
  return value === "new" ? value : resolve(cwd, value);
}

export function parseDevUserDirectory(
  args,
  cwd = process.cwd(),
  npmUserDir = process.env.npm_config_user_dir,
) {
  const forwarded = [];
  let userDir;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg !== "--user-dir" && !arg.startsWith("--user-dir=")) {
      forwarded.push(arg);
      continue;
    }
    if (userDir !== undefined)
      throw new Error("--user-dir can only be specified once");
    const value = arg === "--user-dir" ? args[++index] : arg.slice(11);
    userDir = resolveUserDirectory(value, cwd);
  }
  // npm may consume --user-dir before the script receives its arguments.
  // In the space form it exports "true" and leaves the value as a positional arg.
  if (userDir === undefined && npmUserDir) {
    const value = npmUserDir === "true" ? forwarded.shift() : npmUserDir;
    userDir = resolveUserDirectory(value, cwd);
  }
  return { args: forwarded, userDir };
}

export function prepareDevUserDirectory(
  userDir,
  { fallback, freshRoot, home = homedir() },
) {
  if (userDir === "new") {
    mkdirSync(freshRoot, { recursive: true });
    return mkdtempSync(join(freshRoot, "profile-"));
  }
  const location = join(home, ".yomni-location.json");
  let configured;
  if (!userDir && !fallback && existsSync(location)) {
    configured = JSON.parse(readFileSync(location, "utf8")).path;
    if (typeof configured !== "string" || !isAbsolute(configured))
      throw new Error("Invalid Yomni storage location");
  }
  const directory = userDir ?? fallback ?? configured ?? join(home, ".yomni");
  mkdirSync(directory, { recursive: true });
  return directory;
}
