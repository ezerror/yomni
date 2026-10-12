import {
  pathToFileURL as localFileUrl,
  fileURLToPath as localFilePath,
} from "node:url";
import native, { posix } from "node:path";

/** Opaque host profile ID; credentials and host names never form filesystem paths. */
export function isRemotePath(
  path: unknown,
): path is string & { readonly __sshWorkspace: unique symbol } {
  return typeof path === "string" && path.startsWith("ssh://");
}
export function remotePath(path: string): { profileId: string; path: string } {
  const url = new URL(path);
  if (
    url.protocol !== "ssh:" ||
    !/^[a-zA-Z0-9-]+$/.test(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid remote workspace path");
  const decoded = decodeURIComponent(url.pathname);
  if (decoded.includes("\0") || decoded.includes("\\"))
    throw new Error("Invalid remote path");
  return { profileId: url.hostname, path: posix.normalize(decoded) };
}
export function workspaceUri(profileId: string, path: string): string {
  if (
    !/^[a-zA-Z0-9-]+$/.test(profileId) ||
    !posix.isAbsolute(path) ||
    /[\0\\]/.test(path)
  )
    throw new Error("Invalid remote workspace");
  return `ssh://${profileId}${posix.normalize(path).split("/").map(encodeURIComponent).join("/")}`;
}
export function join(...parts: string[]): string {
  if (!isRemotePath(parts[0])) return native.join(...parts);
  const root = remotePath(parts[0]);
  return workspaceUri(root.profileId, posix.join(root.path, ...parts.slice(1)));
}
export function resolve(...parts: string[]): string {
  const base = parts.findIndex(isRemotePath);
  if (base < 0) return native.resolve(...parts);
  const root = remotePath(parts[base]!);
  const rest = parts.slice(base + 1).map((part) => {
    if (!isRemotePath(part)) return part;
    const target = remotePath(part);
    if (target.profileId !== root.profileId)
      throw new Error("Different SSH connections");
    return target.path;
  });
  return workspaceUri(root.profileId, posix.resolve(root.path, ...rest));
}
export function dirname(path: string): string {
  if (!isRemotePath(path)) return native.dirname(path);
  const root = remotePath(path);
  return workspaceUri(root.profileId, posix.dirname(root.path));
}
export function basename(path: string, suffix?: string): string {
  return isRemotePath(path)
    ? posix.basename(remotePath(path).path, suffix)
    : native.basename(path, suffix);
}
export function extname(path: string): string {
  return isRemotePath(path)
    ? posix.extname(remotePath(path).path)
    : native.extname(path);
}
export function relative(from: string, to: string): string {
  if (!isRemotePath(from) && !isRemotePath(to))
    return native.relative(from, to);
  if (!isRemotePath(from)) throw new Error("Mixed local and remote paths");
  const root = remotePath(from);
  const target = isRemotePath(to)
    ? remotePath(to)
    : { profileId: root.profileId, path: to };
  if (target.profileId !== root.profileId)
    throw new Error("Different SSH connections");
  return posix.relative(root.path, target.path);
}
export const isAbsolute = (path: string): boolean =>
  isRemotePath(path) || native.isAbsolute(path) || posix.isAbsolute(path);
export const sep = native.sep;
export { posix };

export function pathToFileURL(path: string): URL {
  return isRemotePath(path)
    ? new URL(
        "file://" +
          remotePath(path).path.split("/").map(encodeURIComponent).join("/"),
      )
    : localFileUrl(path);
}
export function fileURLToPath(url: string | URL, workspace?: string): string {
  if (!isRemotePath(workspace)) return localFilePath(url);
  const address = new URL(url);
  if (
    address.protocol !== "file:" ||
    (address.hostname && address.hostname !== "localhost")
  )
    throw new Error("Invalid remote file URL");
  return workspaceUri(
    remotePath(workspace).profileId,
    decodeURIComponent(address.pathname),
  );
}
export function physicalPath(path: string | undefined): string | undefined {
  return isRemotePath(path) ? remotePath(path).path : path;
}
