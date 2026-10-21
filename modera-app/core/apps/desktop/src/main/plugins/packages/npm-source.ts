import { createHash } from "node:crypto";
import { parsePluginNpmPackage } from "@modera/plugin-host";
import { packageDigest } from "./installation-tree";

async function body(
  url: URL,
  maximum: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
    credentials: "omit",
  });
  if (!response.ok || !response.body)
    throw new Error(`Plugin registry request failed (${response.status})`);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maximum)
        throw new Error("Plugin registry response limit exceeded");
      chunks.push(Buffer.from(chunk.value));
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Fetch exact npm releases only; metadata is inspected before requesting executable bytes. */
export async function fetchNpmPlugin(
  name: string,
  version: string,
  registryInput: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (
    !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) ||
    name.length > 214 ||
    !/^[0-9A-Za-z.+-]{5,120}$/.test(version)
  )
    throw new Error("Explicit npm plugin name and version required");
  const registry = new URL(registryInput);
  if (
    registry.protocol !== "https:" ||
    registry.username ||
    registry.password ||
    registry.search ||
    registry.hash
  )
    throw new Error("Invalid plugin registry");
  if (!registry.pathname.endsWith("/")) registry.pathname += "/";
  const metadata = JSON.parse(
    (
      await body(
        new URL(
          `${encodeURIComponent(name)}/${encodeURIComponent(version)}`,
          registry,
        ),
        2 * 1024 * 1024,
        signal,
      )
    ).toString("utf8"),
  );
  const pkg = parsePluginNpmPackage(metadata);
  if (pkg.name !== name || pkg.version !== version)
    throw new Error("Npm registry plugin identity mismatch");
  const tarball = new URL(metadata.dist?.tarball);
  const integrity: unknown = metadata.dist?.integrity;
  if (
    tarball.protocol !== "https:" ||
    tarball.origin !== registry.origin ||
    tarball.username ||
    tarball.password ||
    tarball.hash ||
    tarball.search
  )
    throw new Error("Unapproved npm plugin download origin");
  if (
    typeof integrity !== "string" ||
    !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity)
  )
    throw new Error("Npm plugin requires SHA-512 integrity");
  const archive = await body(tarball, 128 * 1024 * 1024, signal);
  if (
    `sha512-${createHash("sha512").update(archive).digest("base64")}` !==
    integrity
  )
    throw new Error("Npm download integrity mismatch");
  signal.throwIfAborted();
  return { package: pkg, archive, sha256: packageDigest(archive), integrity };
}
