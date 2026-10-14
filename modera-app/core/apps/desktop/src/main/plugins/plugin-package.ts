import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { hostCompatibilityIssues } from "@modera/contracts";
import { parsePluginManifest } from "@modera/plugin-host";

export const PACKAGE_LIMIT = 64 * 1024 * 1024;
const TREE_LIMIT = 192 * 1024 * 1024;
export const digest = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
export function safePackagePath(path: string) {
  if (
    path.length > 240 ||
    path
      .split("/")
      .some(
        (part) =>
          !/^[A-Za-z0-9_@+.-]+$/.test(part) ||
          part === "." ||
          part === ".." ||
          part.endsWith(".") ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
  )
    throw new Error("Unsafe package path: " + path);
  return path;
}
export function treeDigest(files: Record<string, Buffer>) {
  return digest(
    JSON.stringify(
      Object.keys(files)
        .sort()
        .map((path) => [path, digest(files[path]!)]),
    ),
  );
}
export function decodePackage(bytes: Buffer) {
  if (bytes.length > PACKAGE_LIMIT)
    throw new Error("Plugin package exceeds 64 MiB");
  const version = z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .max(40);
  const value = z
    .object({
      format: z.literal(1),
      compatibility: z
        .object({
          minHostVersion: version,
          maxHostVersion: version,
          platforms: z.array(z.string().max(40)).min(1).max(12),
        })
        .strict(),
      files: z.record(z.string()),
    })
    .strict()
    .parse(
      JSON.parse(
        gunzipSync(bytes, { maxOutputLength: TREE_LIMIT }).toString("utf8"),
      ),
    );
  const files: Record<string, Buffer> = Object.create(null);
  const seen = new Set<string>();
  if (Object.keys(value.files).length > 4096)
    throw new Error("Too many package files");
  let size = 0;
  for (const [path, encoded] of Object.entries(value.files)) {
    safePackagePath(path);
    if (seen.has(path.toLowerCase()))
      throw new Error("Package path case collision");
    seen.add(path.toLowerCase());
    const content = Buffer.from(encoded, "base64");
    if (content.toString("base64") !== encoded)
      throw new Error("Invalid package encoding");
    size += content.length;
    if (size > 128 * 1024 * 1024)
      throw new Error("Package assets exceed 128 MiB");
    files[path] = content;
  }
  for (const path of seen) {
    const parts = path.split("/");
    while (parts.length > 1) {
      parts.pop();
      if (seen.has(parts.join("/")))
        throw new Error("Package file/directory collision");
    }
  }
  if (!files["plugin.json"] || files["plugin.json"].length > 256_000)
    throw new Error("Missing or oversized manifest");
  const manifest = parsePluginManifest(
    JSON.parse(files["plugin.json"].toString("utf8")),
  );
  const issues = hostCompatibilityIssues(manifest);
  if (issues.length)
    throw new Error(
      `插件与当前 Modera 不兼容：缺少插件要求的宿主能力。请升级 Modera 后重试；如果刚刚更新过，请完全退出并重新启动。详情：${issues.join("; ")}`,
    );
  if (
    manifest.kind === "skill" ||
    (!manifest.lightweight &&
      (!manifest.main.endsWith(".cjs") ||
        !files[safePackagePath(manifest.main)]))
  )
    throw new Error("Compiled plugin entry required");
  for (const frontend of Object.values(manifest.frontends ?? {})) {
    if (!files[safePackagePath(`${frontend.root}/${frontend.entry}`)])
      throw new Error("Missing frontend entry");
  }
  return {
    manifest,
    files,
    compatibility: value.compatibility,
    treeDigest: treeDigest(files),
  };
}
/** Exact immutable tree verification, including binary assets; never follows filesystem links. */
export async function readPackageTree(
  root: string,
): Promise<Record<string, Buffer>> {
  const files: Record<string, Buffer> = Object.create(null);
  let size = 0;
  async function walk(path: string) {
    for (const item of await readdir(join(root, path), {
      withFileTypes: true,
    })) {
      const relative = path ? `${path}/${item.name}` : item.name;
      safePackagePath(relative);
      const stat = await lstat(join(root, relative));
      if (stat.isSymbolicLink())
        throw new Error("Package filesystem links are forbidden");
      if (stat.isDirectory()) await walk(relative);
      else if (stat.isFile()) {
        size += stat.size;
        if (size > 128 * 1024 * 1024 || Object.keys(files).length >= 4096)
          throw new Error("Package tree too large");
        files[relative] = await readFile(join(root, relative));
      } else throw new Error("Invalid package file");
    }
  }
  await walk("");
  return files;
}
