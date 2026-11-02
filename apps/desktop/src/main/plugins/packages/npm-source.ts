import { createHash } from "node:crypto";
import { parsePluginNpmPackage } from "@anypal/plugin-host";
import { packageDigest } from "./package-digest";

async function body(
  url: URL,
  signal: AbortSignal,
  request: typeof fetch,
): Promise<Buffer> {
  const response = await request(url, {
    redirect: "error",
    signal,
    credentials: "omit",
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Plugin registry request failed (${response.status})`);
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      chunks.push(Buffer.from(chunk.value));
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Discovery may resolve latest; installation always retains the inspected exact version. */
export async function fetchNpmPlugin(
  name: string,
  version: string | undefined,
  registryInput: string,
  signal: AbortSignal,
  request: typeof fetch = fetch,
) {
  signal.throwIfAborted();
  if (
    !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) ||
    name.length > 214 ||
    (version !== undefined && !/^[0-9A-Za-z.+-]+$/.test(version))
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
          `${encodeURIComponent(name)}/${encodeURIComponent(version ?? "latest")}`,
          registry,
        ),
        signal,
        request,
      )
    ).toString("utf8"),
  );
  const pkg = parsePluginNpmPackage(metadata);
  if (pkg.name !== name || (version !== undefined && pkg.version !== version))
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
  const archive = await body(tarball, signal, request);
  if (
    `sha512-${createHash("sha512").update(archive).digest("base64")}` !==
    integrity
  )
    throw new Error("Npm download integrity mismatch");
  signal.throwIfAborted();
  return {
    package: pkg,
    archive,
    sha256: packageDigest(archive),
    integrity,
    url: tarball.href,
  };
}
