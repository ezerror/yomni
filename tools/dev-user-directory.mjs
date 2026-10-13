import { mkdirSync, mkdtempSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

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
    if (!value?.trim() || value.startsWith("--"))
      throw new Error("--user-dir requires default, new, or a directory path");
    userDir = ["default", "new"].includes(value) ? value : resolve(cwd, value);
  }
  // npm may consume --user-dir before the script receives its arguments.
  // In the space form it exports "true" and leaves the value as a positional arg.
  if (userDir === undefined && npmUserDir) {
    const value = npmUserDir === "true" ? forwarded.shift() : npmUserDir;
    if (!value?.trim() || value.startsWith("--"))
      throw new Error("--user-dir requires default, new, or a directory path");
    userDir = ["default", "new"].includes(value) ? value : resolve(cwd, value);
  }
  return { args: forwarded, userDir };
}

export function prepareDevUserDirectory(userDir, { fallback, freshRoot }) {
  if (userDir === "new") {
    mkdirSync(freshRoot, { recursive: true });
    return mkdtempSync(join(freshRoot, "profile-"));
  }
  const directory =
    userDir === "default" ? join(homedir(), ".modera") : (userDir ?? fallback);
  mkdirSync(directory, { recursive: true });
  return directory;
}
