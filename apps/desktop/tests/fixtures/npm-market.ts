import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join, dirname, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { c } from "tar";
import type { PluginManifest } from "@anypal/contracts";
import { parsePluginPackage } from "@anypal/plugin-host";
import { pluginPackageFiles } from "./plugin-package";

export function npmFixture(
  id = "example.market",
  patch: Partial<PluginManifest> = {},
  scripts?: Record<string, string>,
) {
  const files = pluginPackageFiles({
    id,
    apiVersion: 1,
    name: id,
    version: "1.0.0",
    main: "dist/index.cjs",
    permissions: [],
    declarations: {},
    activationScope: "global",
    ...patch,
  });
  const pkg = JSON.parse(files["package.json"]!);
  if (scripts) pkg.scripts = scripts;
  files["package.json"] = JSON.stringify(pkg);
  files["dist/index.cjs"] =
    `exports.activate=async()=>{globalThis.__palFixtureActivated=true;return {}};`;
  const root = mkdtempSync(join(tmpdir(), "pal-npm-fixture-"));
  let bytes: Buffer;
  try {
    for (const [path, text] of Object.entries(files)) {
      const file = join(root, "package", path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    c({ file: join(root, "source.tgz"), gzip: true, sync: true, cwd: root }, [
      "package",
    ]);
    bytes = readFileSync(join(root, "source.tgz"));
  } finally {
    const checked = relative(tmpdir(), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe fixture cleanup");
    rmSync(root, { recursive: true, force: true });
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const manifest = parsePluginPackage(
    pkg,
    JSON.parse(files["pal-manifest.json"]!),
  ).manifest;
  const metadata = {
    ...pkg,
    dist: {
      tarball: `https://registry.example/artifacts/${sha256}.tgz`,
      integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    },
  };
  return { bytes, sha256, pkg, manifest, metadata };
}

export function fixtureRegistry(initial: ReturnType<typeof npmFixture>[]) {
  const published = new Map(
    initial.map((item) => [item.pkg.name as string, item]),
  );
  const versions = new Map(
    initial.map((item) => [`${item.pkg.name}@${item.pkg.version}`, item]),
  );
  const requests: string[] = [];
  let offline = false;
  const request = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    requests.push(url.href);
    if (offline) return new Response("offline", { status: 503 });
    if (url.pathname.startsWith("/artifacts/")) {
      const item = [...versions.values(), ...published.values()].find(
        (value) => url.href === value.metadata.dist.tarball,
      );
      return item
        ? new Response(new Uint8Array(item.bytes))
        : new Response("missing", { status: 404 });
    }
    const split = url.pathname.lastIndexOf("/");
    const name = decodeURIComponent(url.pathname.slice(1, split)),
      version = url.pathname.slice(split + 1);
    const item =
      version === "latest"
        ? published.get(name)
        : (versions.get(`${name}@${version}`) ??
          (published.get(name)?.pkg.version === version
            ? published.get(name)
            : undefined));
    return item
      ? Response.json(item.metadata)
      : new Response("missing", { status: 404 });
  }) as typeof fetch;
  return {
    published,
    versions,
    request,
    requests,
    setOffline: (value: boolean) => {
      offline = value;
    },
  };
}
