import { offlineFixture } from "./offline-package.mjs";
import { mkdir, readFile, writeFile, cp } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { stageBundledPlugins } from "../../tools/distribution/bundled-product.mjs";

export async function productFixture(
  root,
  capabilities = { "yomni.plugin.api": 1 },
) {
  const product = join(root, "product");
  const resources = join(product, "resources");
  const packages = join(root, "source-packages");
  for (const path of [
    packages,
    join(resources, "app"),
    join(resources, "config"),
    join(root, "skills", "fixture"),
  ])
    await mkdir(path, { recursive: true });
  const { bytes, entry } = await offlineFixture();
  const lock = { format: 2, plugins: [entry] };
  const config = {
    version: 1,
    profiles: {
      default: {
        plugins: {
          "yomni.fixture": { enabled: true },
          "example.catalog-skill": { enabled: true },
        },
      },
    },
  };
  await writeFile(
    join(root, "skills/catalog.json"),
    JSON.stringify({
      skills: [{ id: "example.catalog-skill", path: "fixture/SKILL.md" }],
    }),
  );
  await writeFile(join(root, "skills/fixture/SKILL.md"), "# Fixture skill\n");
  await cp(join(root, "skills"), join(resources, "skills"), {
    recursive: true,
  });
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
  await stageBundledPlugins(
    packages,
    config,
    join(resources, "plugins"),
    "0.1.0",
    join(root, "prepare-cache"),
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
  const installer = join(fixture.root, "Yomni-Setup-0.1.0-x64.exe");
  await writeFile(
    installer,
    Buffer.concat([Buffer.from("MZfixture"), await readFile(archive)]),
  );
  return installer;
}
