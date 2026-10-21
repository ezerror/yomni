import { inspectInstaller } from "../modera-app/core/tools/distribution/installer-inventory.mjs";
import { selectBundledPlugins } from "../modera-app/core/tools/distribution/bundled-product.mjs";
import { createHash } from "node:crypto";
import { readFile, mkdir, cp, writeFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const host = join(root, "modera-app");
const exec = promisify(execFile);
const require = createRequire(join(host, "package.json"));
export function releaseNotes(text, version) {
  const headings = [...text.matchAll(/^## (.+)$/gm)];
  const section =
    headings.find((item) => item[1].trim() === `v${version}`) ??
    headings.find((item) => item[1].trim() === "未发布");
  if (!section)
    throw new Error(
      "Add release notes for this version or 未发布 before releasing",
    );
  const next = headings.find((item) => item.index > section.index);
  const notes = text
    .slice(section.index + section[0].length, next?.index)
    .trim()
    .replace(/提交主题：[^\n]*/g, "")
    .trim();
  if (!notes) throw new Error("Release notes are empty");
  return notes;
}
export function releaseDraft(releases, tag, expectedTarget) {
  const matches = releases.filter((item) => item.tag_name === tag);
  if (
    matches.length !== 1 ||
    !matches[0].draft ||
    matches[0].prerelease ||
    matches[0].target_commitish !== expectedTarget
  )
    throw new Error("Expected a matching unpublished release draft");
  return matches[0];
}
export async function releaseApi() {
  await mkdir(join(host, "artifacts/app-release-api"), { recursive: true });
  await require("esbuild").build({
    entryPoints: {
      "app-release": join(
        host,
        "core/apps/desktop/src/main/updates/app-release.ts",
      ),
      "host-capabilities": join(
        host,
        "core/packages/contracts/src/host-capabilities.ts",
      ),
    },
    outdir: join(host, "artifacts/app-release-api"),
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
    outExtension: { ".js": ".cjs" },
    tsconfig: join(host, "tsconfig.json"),
    logLevel: "silent",
  });
  return {
    ...require(join(host, "artifacts/app-release-api/app-release.cjs")),
    ...require(join(host, "artifacts/app-release-api/host-capabilities.cjs")),
  };
}
export async function createReleaseMetadata({
  installer,
  version,
  notes,
  expectedLock,
  publishedAt = new Date().toISOString(),
}) {
  const filename = `Modera-Setup-${version}-x64.exe`;
  if (basename(installer) !== filename)
    throw new Error("Installer filename/version mismatch");
  const bytes = await readFile(installer);
  if (!expectedLock) throw new Error("Expected bundled product lock required");
  const actual = await inspectInstaller(bytes, expectedLock);
  if (actual.version !== version)
    throw new Error("Installer application version mismatch");
  if (actual.platform !== "win32" || actual.arch !== "x64")
    throw new Error("Installer platform does not match win32-x64 release");
  const api = await releaseApi();
  return api.parseAppRelease({
    format: 1,
    repository: "modera-ai/modera-releases",
    channel: "stable",
    version,
    publishedAt,
    notes: { zhCN: notes },
    capabilities: actual.capabilities,
    bundledPlugins: actual.bundledPlugins,
    assets: [
      {
        platform: "win32-x64",
        filename,
        url: `https://github.com/modera-ai/modera-releases/releases/download/v${version}/${filename}`,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes: bytes.length,
      },
    ],
  });
}
async function run(directory, ...args) {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run through npm run release:app");
  await new Promise((ok, fail) => {
    const child = spawn(process.execPath, [npm, ...args], {
      cwd: directory,
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", fail);
    child.once("exit", (code) =>
      code === 0 ? ok() : fail(new Error(`Release build exited ${code}`)),
    );
  });
}
export async function releaseApplication(args = process.argv.slice(2)) {
  const value = (name) => {
    const at = args.indexOf(name);
    if (at < 0) return undefined;
    if (!args[at + 1] || args[at + 1].startsWith("--"))
      throw new Error(`Value required: ${name}`);
    return args[at + 1];
  };
  for (const arg of args.filter((a) => a.startsWith("--")))
    if (!["--publish", "--installer", "--notes", "--skip-checks"].includes(arg))
      throw new Error(`Unknown release option: ${arg}`);
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("The desktop release command currently builds Windows x64");
  const { version } = JSON.parse(
    await readFile(join(host, "package.json"), "utf8"),
  );
  const api = await releaseApi();
  api.compareAppVersions(version, version);
  const publish = args.includes("--publish");
  const skipChecks = args.includes("--skip-checks");
  const source = (
    await exec("git", ["rev-parse", "HEAD"], { cwd: root, windowsHide: true })
  ).stdout.trim();
  const dirty = (
    await exec("git", ["status", "--porcelain"], {
      cwd: root,
      windowsHide: true,
    })
  ).stdout.trim();
  const gh =
    process.env.MODERA_GH_COMMAND ||
    (existsSync(resolve(root, "../tools/gh.exe"))
      ? resolve(root, "../tools/gh.exe")
      : "gh");
  let distributionBranch = "main";
  if (publish) {
    if (dirty)
      throw new Error(
        "Commit reviewed source and release version before publishing; local packaging works without --publish",
      );
    if (value("--installer"))
      throw new Error(
        "Publishing builds from source; --installer is only for local preview",
      );
    const origin = (
      await exec("git", ["remote", "get-url", "origin"], {
        cwd: root,
        windowsHide: true,
      })
    ).stdout.trim();
    if (
      !/^(https:\/\/github\.com\/|git@github\.com:)modera-ai\/modera(?:\.git)?$/.test(
        origin,
      )
    )
      throw new Error("Publish from the official source repository");
    await exec(gh, ["auth", "status"], { windowsHide: true });
    try {
      const latest = JSON.parse(
        (
          await exec(
            gh,
            ["api", "repos/modera-ai/modera-releases/releases/latest"],
            { windowsHide: true },
          )
        ).stdout,
      );
      if (
        api.compareAppVersions(version, latest.tag_name.replace(/^v/, "")) <= 0
      )
        throw new Error(
          "Use a new version higher than the latest published application",
        );
    } catch (error) {
      if (!String(error.stderr).includes("404")) throw error;
    }
    const branch = (
      await exec("git", ["branch", "--show-current"], {
        cwd: root,
        windowsHide: true,
      })
    ).stdout.trim();
    const remote = JSON.parse(
      (
        await exec(
          gh,
          ["api", `repos/modera-ai/modera/git/ref/heads/${branch}`],
          { windowsHide: true },
        )
      ).stdout,
    ).object.sha;
    if (source !== remote)
      throw new Error("Push the reviewed source commit before publishing");
  }
  const noteFile = value("--notes");
  const notes = noteFile
    ? await readFile(resolve(noteFile), "utf8")
    : releaseNotes(
        await readFile(
          resolve(root, "../modera-docs/releases/modera/RELEASE_NOTES_ZH.md"),
          "utf8",
        ),
        version,
      );
  let installer = value("--installer");
  if (!installer) {
    const before = new Set(
      await readdir(join(host, "release")).catch((error) => {
        if (error.code === "ENOENT") return [];
        throw error;
      }),
    );
    if (skipChecks)
      console.log(
        "Release checks skipped by explicit --skip-checks; building and verifying release assets.",
      );
    else await run(root, "run", "check:release");
    await run(root, "run", "package:desktop");
    const products = (await readdir(join(host, "release")))
      .filter((name) => name.startsWith("modera-") && !before.has(name))
      .sort()
      .reverse();
    let product;
    for (const name of products) {
      try {
        product = JSON.parse(
          await readFile(join(host, "release", name, "result.json"), "utf8"),
        ).paths[0];
        break;
      } catch {}
    }
    if (!product) throw new Error("Packaged product result is missing");
    const installed = JSON.parse(
      await readFile(join(product, "resources/app/package.json"), "utf8"),
    );
    if (installed.version !== version)
      throw new Error("Packaged application version mismatch");
    const prior = new Set(await readdir(join(host, "release")));
    await run(host, "run", "package:installer", "--", product);
    const outputs = (await readdir(join(host, "release")))
      .filter((name) => name.startsWith("installer-") && !prior.has(name))
      .sort()
      .reverse();
    if (outputs.length !== 1) throw new Error("Installer output is ambiguous");
    installer = join(
      host,
      "release",
      outputs[0],
      `Modera-Setup-${version}-x64.exe`,
    );
  }
  installer = resolve(installer);
  const lock = JSON.parse(
    await readFile(join(host, "core/plugin-packages/lock.json"), "utf8"),
  );
  const { parse } = require("yaml");
  const config = parse(
    await readFile(join(host, "core/config/default.yml"), "utf8"),
  );
  const expectedLock = selectBundledPlugins(lock, config);
  const selected = expectedLock.plugins;
  const metadata = await createReleaseMetadata({
    installer,
    version,
    notes,
    expectedLock,
  });
  const output = join(host, "release", `app-release-${version}-${Date.now()}`);
  await mkdir(output, { recursive: true });
  await cp(installer, join(output, basename(installer)));
  await writeFile(
    join(output, "app-release.json"),
    JSON.stringify(metadata, null, 2),
  );
  await writeFile(join(output, "release-notes.md"), notes);
  await writeFile(
    join(output, "provenance.json"),
    JSON.stringify(
      {
        source: value("--installer") ? null : source,
        verifiedAgainst: source,
        dirty: !!dirty,
        checksSkipped: skipChecks,
        bundledSources: selected.map((item) => ({
          id: item.id,
          source: item.source,
        })),
        repository: "modera-ai/modera-releases",
      },
      null,
      2,
    ),
  );
  if (publish) {
    const finalSource = (
      await exec("git", ["rev-parse", "HEAD"], { cwd: root, windowsHide: true })
    ).stdout.trim();
    const finalDirty = (
      await exec("git", ["status", "--porcelain"], {
        cwd: root,
        windowsHide: true,
      })
    ).stdout.trim();
    if (finalSource !== source || finalDirty)
      throw new Error(
        "Source changed during the release build; local output was preserved, nothing was published",
      );
    let distribution;
    try {
      distribution = JSON.parse(
        (
          await exec(gh, ["api", "repos/modera-ai/modera-releases"], {
            windowsHide: true,
          })
        ).stdout,
      );
    } catch (error) {
      if (!String(error.stderr).includes("404")) throw error;
      await exec(
        gh,
        [
          "repo",
          "create",
          "modera-ai/modera-releases",
          "--public",
          "--description",
          "Official Modera desktop installers and update metadata",
        ],
        { windowsHide: true },
      );
      await exec(
        gh,
        [
          "api",
          "repos/modera-ai/modera-releases/contents/.gitkeep",
          "--method",
          "PUT",
          "-f",
          "message=chore: initialize distribution repository",
          "-f",
          "content=",
        ],
        { windowsHide: true },
      );
      distribution = JSON.parse(
        (
          await exec(gh, ["api", "repos/modera-ai/modera-releases"], {
            windowsHide: true,
          })
        ).stdout,
      );
    }
    if (distribution.private)
      throw new Error(
        "The distribution repository must be public for anonymous client updates",
      );
    distributionBranch = distribution.default_branch;

    await exec(
      gh,
      [
        "release",
        "create",
        `v${version}`,
        join(output, basename(installer)),
        join(output, "app-release.json"),
        join(output, "provenance.json"),
        "--repo",
        "modera-ai/modera-releases",
        "--target",
        distributionBranch,
        "--title",
        `Modera v${version}`,
        "--notes-file",
        join(output, "release-notes.md"),
        "--draft",
      ],
      { windowsHide: true, timeout: 30 * 60 * 1000 },
    );
    const published = releaseDraft(
      JSON.parse(
        (
          await exec(
            gh,
            ["api", "repos/modera-ai/modera-releases/releases?per_page=100"],
            { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
          )
        ).stdout,
      ),
      `v${version}`,
      distributionBranch,
    );
    const asset = published.assets.find(
      (item) => item.name === metadata.assets[0].filename,
    );
    const uploadedMetadata = published.assets.find(
      (item) => item.name === "app-release.json",
    );
    const metadataBytes = await readFile(join(output, "app-release.json"));
    if (
      !asset ||
      asset.size !== metadata.assets[0].bytes ||
      asset.digest !== `sha256:${metadata.assets[0].sha256}` ||
      !uploadedMetadata ||
      uploadedMetadata.size !== metadataBytes.length ||
      uploadedMetadata.digest !==
        `sha256:${createHash("sha256").update(metadataBytes).digest("hex")}`
    )
      throw new Error(
        "Draft release upload verification failed; draft was preserved",
      );
    await exec(
      gh,
      [
        "release",
        "edit",
        `v${version}`,
        "--repo",
        "modera-ai/modera-releases",
        "--draft=false",
        "--latest",
      ],
      { windowsHide: true },
    );
  }
  console.log(`${publish ? "Published" : "Local release prepared"}: ${output}`);
  return { output, metadata, published: publish };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await releaseApplication();
