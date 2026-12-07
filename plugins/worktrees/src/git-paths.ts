import { posix, win32 } from "node:path";

type GitPathOptions = {
  platform?: NodeJS.Platform;
  wslDistro?: string;
};

const windowsAbsolute = /^(?:[a-z]:[\\/]|[\\/]{2})/i;
const posixAbsolute = /^\/(?!\/)/;
const wslUnc = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)([\\/].*)?$/is;
const mountedDrive = /^\/mnt\/([a-z])(?:\/(.*))?$/is;

function windowsMount(path: string): string | undefined {
  const match = mountedDrive.exec(path);
  if (!match) return;
  return (
    match[1]!.toUpperCase() + ":\\" + (match[2] ?? "").replaceAll("/", "\\")
  );
}

function windowsGuestPath(path: string, distro?: string): string {
  return (
    windowsMount(path) ??
    (distro
      ? "\\\\wsl.localhost\\" + distro + path.replaceAll("/", "\\")
      : path)
  );
}

/** Only remove the record terminator from Git's path output, including for spaces in names. */
export function gitPathLine(text: string): string {
  return text.replace(/\r?\n$/, "");
}

/** Interpret path pointers in the namespace of the Git checkout that produced them. */
export function resolveGitMetadataPath(
  base: string,
  path: string,
  { platform = process.platform, wslDistro }: GitPathOptions = {},
): string {
  const fromBase = wslUnc.exec(base)?.[1];
  if (posixAbsolute.test(path) && (fromBase || platform === "win32"))
    return windowsGuestPath(path, fromBase ?? wslDistro);
  if (windowsAbsolute.test(path) || posix.isAbsolute(path)) return path;
  return (
    platform === "win32" || windowsAbsolute.test(base) ? win32 : posix
  ).resolve(base, path);
}

/** Git's NUL-delimited worktree listing does not include a line terminator. */
export function resolveWorktreeHostPath(
  path: string,
  options?: GitPathOptions,
): string {
  return posixAbsolute.test(path)
    ? resolveGitMetadataPath("", path, options)
    : path;
}

function comparable(path: string, options: GitPathOptions) {
  const platform = options.platform ?? process.platform;
  const native = resolveWorktreeHostPath(path, options);
  const guest = wslUnc.exec(native);
  if (guest) {
    const tail = (guest[2] ?? "/").replaceAll("\\", "/");
    const mounted = windowsMount(tail);
    if (!mounted) {
      return {
        root: "wsl:" + guest[1]!.toLowerCase(),
        parts: posix.normalize(tail).split("/").filter(Boolean),
        fold: false,
      };
    }
    return comparable(mounted, options);
  }
  if (
    windowsAbsolute.test(native) ||
    (platform === "win32" && !posixAbsolute.test(native))
  ) {
    const normalized = win32.resolve(native);
    const root = win32.parse(normalized).root;
    return {
      root: root.toLowerCase(),
      parts: normalized.slice(root.length).split("\\").filter(Boolean),
      fold: true,
    };
  }
  let normalized = posix.resolve(native);
  if (
    platform === "darwin" &&
    (normalized === "/private/tmp" || normalized.startsWith("/private/tmp/"))
  )
    normalized = normalized.slice("/private".length);
  return {
    root: "/",
    parts: normalized.split("/").filter(Boolean),
    fold: false,
  };
}

/** Returns a relative path only within the same filesystem and directory. */
export function relativeWorktreePath(
  root: string,
  candidate: string,
  options: GitPathOptions = {},
): string | null {
  const base = comparable(root, options);
  const target = comparable(candidate, options);
  if (base.root !== target.root || base.parts.length > target.parts.length)
    return null;
  const matches = base.parts.every((segment, index) =>
    base.fold
      ? segment.toLowerCase() === target.parts[index]!.toLowerCase()
      : segment === target.parts[index],
  );
  return matches ? target.parts.slice(base.parts.length).join("/") : null;
}

export function sameWorktreePath(
  left: string,
  right: string,
  options?: GitPathOptions,
): boolean {
  return relativeWorktreePath(left, right, options) === "";
}
