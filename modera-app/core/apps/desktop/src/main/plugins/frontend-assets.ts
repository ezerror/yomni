import { open, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, relative } from "node:path";
import type { PluginManifest } from "@modera/contracts";
export const HOST_RENDERER_ASSET_MAX_BYTES = 12 * 1024 * 1024;
const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".gif": "image/gif",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};
function inside(root: string, target: string): void {
  const path = relative(root, target);
  if (path.startsWith("..") || isAbsolute(path))
    throw new Error("Frontend asset escapes its root");
}
export function frontendAssets(root: string, manifest: PluginManifest) {
  return async (
    name: string,
    path: string,
  ): Promise<{ body: Uint8Array; mime: string }> => {
    if (
      !Object.hasOwn(manifest.frontends ?? {}, name) &&
      !Object.hasOwn(manifest.hostRenderers ?? {}, name)
    )
      throw new Error("Unknown frontend");
    const definition =
      manifest.frontends?.[name] ?? manifest.hostRenderers?.[name];
    if (!definition) throw new Error("Unknown frontend");
    // 每次读取重新验证真实路径，禁止通过链接读取后端代码或工作区文件。
    const canonicalRoot = await realpath(root);
    const directory = await realpath(join(canonicalRoot, definition.root));
    inside(canonicalRoot, directory);
    if (
      !path ||
      path.includes("..") ||
      path.includes(":") ||
      isAbsolute(path) ||
      path.includes("\\")
    )
      throw new Error("Invalid frontend asset path");
    const target = await realpath(join(directory, path));
    inside(directory, target);
    const mime = types[extname(target).toLowerCase()];
    if (!mime) throw new Error("Unsupported frontend asset type");
    const handle = await open(target, "r");
    try {
      const stat = await handle.stat();
      const maxBytes = Object.hasOwn(manifest.hostRenderers ?? {}, name)
        ? HOST_RENDERER_ASSET_MAX_BYTES
        : 4 * 1024 * 1024;
      if (!stat.isFile() || stat.size > maxBytes)
        throw new Error("Frontend asset too large");
      const bytes = Buffer.alloc(stat.size + 1);
      let bytesRead = 0;
      while (bytesRead < bytes.length) {
        const chunk = await handle.read(
          bytes,
          bytesRead,
          bytes.length - bytesRead,
          bytesRead,
        );
        if (!chunk.bytesRead) break;
        bytesRead += chunk.bytesRead;
      }
      if (bytesRead !== stat.size)
        throw new Error("Frontend asset changed while reading");
      return { body: bytes.subarray(0, bytesRead), mime };
    } finally {
      await handle.close();
    }
  };
}
