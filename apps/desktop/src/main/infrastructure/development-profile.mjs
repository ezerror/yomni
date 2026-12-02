import { readFileSync, realpathSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

function absolutePathField(file, field) {
  let contents;
  try {
    contents = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const value = JSON.parse(contents)?.[field];
    return typeof value === "string" && isAbsolute(value)
      ? resolve(value)
      : undefined;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

function canonicalPath(path) {
  try {
    return realpathSync.native(path);
  } catch (error) {
    const parent = dirname(path);
    if (!["ENOENT", "ENOTDIR"].includes(error.code) || parent === path)
      throw error;
    return join(canonicalPath(parent), basename(path));
  }
}

function includesPath(root, path) {
  const suffix = relative(root, path);
  return (
    suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix)
  );
}

function overlaps(left, right) {
  return includesPath(left, right) || includesPath(right, left);
}

function defaultDevelopmentProfile(home) {
  return resolve(home, ".yomni-dev");
}

export function developmentProfileLocation(home, explicit) {
  const development = explicit
    ? resolve(explicit)
    : defaultDevelopmentProfile(home);
  const canonicalDevelopment = canonicalPath(development);
  const official = [
    resolve(home, ".yomni"),
    absolutePathField(join(home, ".yomni-location.json"), "path"),
    absolutePathField(join(home, ".yomni-relocation.json"), "destination"),
  ].filter(Boolean);
  if (
    official.some(
      (directory) =>
        overlaps(directory, development) ||
        overlaps(canonicalPath(directory), canonicalDevelopment),
    )
  ) {
    throw new Error(
      "The development data directory overlaps Yomni's installed profile. Choose a separate directory with --user-dir.",
    );
  }
  return development;
}

export function assertInstalledProfileLocation(home, directory) {
  const development = defaultDevelopmentProfile(home);
  if (
    overlaps(directory, development) ||
    overlaps(canonicalPath(directory), canonicalPath(development))
  ) {
    throw new Error(
      "Choose an empty directory outside the Yomni Dev data directory",
    );
  }
}
