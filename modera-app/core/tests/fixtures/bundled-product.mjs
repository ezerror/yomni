import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

export async function productFixture(
  root,
  capabilities = { "pal.plugin.api": 1 },
) {
  const product = join(root, "product");
  const resources = join(product, "resources");
  const packages = join(resources, "plugin-packages");
  for (const path of [
    packages,
    join(resources, "app"),
    join(resources, "config"),
  ])
    await mkdir(path, { recursive: true });
  const bytes = gzipSync(
    JSON.stringify({
      format: 1,
      compatibility: {
        minHostVersion: "0.1.0",
        maxHostVersion: "1.0.0",
        platforms: ["any"],
      },
      files: {
        "plugin.json": Buffer.from(
          JSON.stringify({
            apiVersion: 1,
            id: "pal.fixture",
            name: "Fixture",
            version: "0.1.0",
            main: "dist/index.cjs",
            permissions: [],
            declarations: {},
          }),
        ).toString("base64"),
        "dist/index.cjs": Buffer.from("exports.activate=()=>({});").toString(
          "base64",
        ),
      },
    }),
  );
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const entry = {
    id: "pal.fixture",
    directory: "fixture",
    version: "0.1.0",
    package: `pal.fixture-0.1.0-${sha256.slice(0, 12)}.moderax`,
    sha256,
    source: {
      repository: "example/plugin-fixture",
      commit: "a".repeat(40),
      dirty: false,
    },
  };
  const lock = { format: 1, plugins: [entry] };
  const config = {
    version: 1,
    profiles: {
      default: {
        plugins: {
          "pal.fixture": { enabled: true },
          "pal.find-skills": { enabled: true },
        },
      },
    },
  };
  await writeFile(join(packages, entry.package), bytes);
  await writeFile(join(packages, "lock.json"), JSON.stringify(lock));
  await writeFile(
    join(resources, "config/default.yml"),
    JSON.stringify(config),
  );
  await writeFile(
    join(resources, "app/package.json"),
    JSON.stringify({ version: "0.1.0" }),
  );
  await writeFile(
    join(resources, "host-runtime.json"),
    JSON.stringify({ platform: "win32", arch: "x64", capabilities }),
  );
  return { root, product, packages, entry, lock, config, bytes };
}

export async function installerFixture(fixture, extraMembers = []) {
  const archive = join(fixture.root, "application.7z");
  const tar =
    process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe")
      : "tar";
  await promisify(execFile)(
    tar,
    [
      "--format=7zip",
      "-cf",
      archive,
      "-C",
      fixture.product,
      "resources",
      ...extraMembers,
    ],
    { windowsHide: true },
  );
  const installer = join(fixture.root, "Modera-Setup-0.1.0-x64.exe");
  await writeFile(
    installer,
    Buffer.concat([Buffer.from("MZfixture"), await readFile(archive)]),
  );
  return installer;
}
