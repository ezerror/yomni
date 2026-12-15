import {
  cnbCommand,
  describeAsset,
  mirrorRelease,
  preflightCnb,
  recoverRelease,
  verifyGithubAssets,
} from "./cnb-release.mjs";
import { inspectInstaller } from "../apps/desktop/tools/distribution/installer-inventory.mjs";
import {
  assertBundledSubset,
  selectBundledPlugins,
} from "../apps/desktop/tools/distribution/bundled-product.mjs";
import { bundledSkillCatalog } from "./bundled-plugins.mjs";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  readFile,
  mkdir,
  mkdtemp,
  copyFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import {
  join,
  resolve,
  dirname,
  basename,
  relative,
  isAbsolute,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import { productBrand } from "./product-brand.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const host = join(root, "apps/desktop");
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
      "app-release": join(root, "plugins/updates/src/release.ts"),
      "host-capabilities": join(
        host,
        "../../packages/contracts/src/host-capabilities.ts",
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
async function releaseMetadata(
  {
    installer,
    version,
    notes,
    expectedLock,
    publishedAt = new Date().toISOString(),
  },
  inspection,
) {
  const filename = `${productBrand.installerPrefix}-${version}-x64.exe`;
  if (basename(installer) !== filename)
    throw new Error("Installer filename/version mismatch");
  if (!expectedLock) throw new Error("Expected bundled product lock required");
  if (!inspection) {
    const bytes = await readFile(installer);
    inspection = {
      inventory: await inspectInstaller(bytes, expectedLock),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
    };
  }
  const actual = inspection.inventory;
  if (actual.version !== version)
    throw new Error("Installer application version mismatch");
  if (actual.platform !== "win32" || actual.arch !== "x64")
    throw new Error("Installer platform does not match win32-x64 release");
  const api = await releaseApi();
  return api.parseAppRelease({
    format: 1,
    repository: "ezerror/yomni",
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
        url: `https://github.com/ezerror/yomni/releases/download/v${version}/${filename}`,
        sha256: inspection.sha256,
        bytes: inspection.bytes,
      },
    ],
  });
}

export function createReleaseMetadata(options) {
  return releaseMetadata(options);
}

/** Write the current Yomni installer and release feed. */
export async function writeReleaseAssets(output, installer, metadata) {
  const {
    filename,
    bytes: expectedBytes,
    sha256: expectedHash,
  } = metadata.assets[0];
  const feedName = "app-release-yomni.json";
  const feed = Buffer.from(JSON.stringify(metadata, null, 2));
  await mkdir(output, { recursive: true });
  const staging = await mkdtemp(join(output, ".release-assets-"));
  const stagedInstaller = join(staging, "installer.exe");
  const stagedFeed = join(staging, "feed.json");
  try {
    await copyFile(installer, stagedInstaller);
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of createReadStream(stagedInstaller)) {
      bytes += chunk.length;
      hash.update(chunk);
    }
    const sha256 = hash.digest("hex");
    if (bytes !== expectedBytes || sha256 !== expectedHash)
      throw new Error(
        "Installer copy does not match the verified release metadata",
      );

    await writeFile(stagedFeed, feed);
    const file = join(output, filename);
    const feedFile = join(output, feedName);
    await rename(stagedInstaller, file);
    await rename(stagedFeed, feedFile);
    return [
      { file, name: filename, bytes, sha256 },
      {
        file: feedFile,
        name: feedName,
        bytes: feed.length,
        sha256: createHash("sha256").update(feed).digest("hex"),
      },
    ];
  } finally {
    await Promise.all(
      [stagedInstaller, stagedFeed].map((file) => rm(file, { force: true })),
    );
    await rmdir(staging);
  }
}
async function run(directory, args, env = process.env) {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run through npm run release:app");
  await new Promise((ok, fail) => {
    const child = spawn(process.execPath, [npm, ...args], {
      cwd: directory,
      env,
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", fail);
    child.once("exit", (code) =>
      code === 0 ? ok() : fail(new Error(`Release build exited ${code}`)),
    );
  });
}

export async function buildReleaseInstaller(output, version, runCommand = run) {
  const portable = join(output, "portable");
  await runCommand(root, ["run", "package:desktop"], {
    ...process.env,
    YOMNI_PACKAGE_OUTPUT: portable,
  });
  const result = JSON.parse(
    await readFile(join(portable, "result.json"), "utf8"),
  );
  if (
    result.format !== "portable-directory" ||
    !Array.isArray(result.paths) ||
    result.paths.length !== 1 ||
    typeof result.paths[0] !== "string" ||
    !isAbsolute(result.paths[0]) ||
    result.bundledLock?.format !== 2 ||
    !Array.isArray(result.bundledLock.plugins)
  )
    throw new Error("Invalid packaged desktop result");
  const product = result.paths[0];
  const inside = relative(portable, product);
  if (
    !inside ||
    inside === ".." ||
    inside.startsWith(`..${sep}`) ||
    isAbsolute(inside)
  )
    throw new Error("Packaged desktop result points outside this build");
  const installed = JSON.parse(
    await readFile(join(product, "resources/app/package.json"), "utf8"),
  );
  if (installed.version !== version)
    throw new Error("Packaged application version mismatch");

  const installerOutput = join(output, "installer");
  // Accept the inspection only from this invocation of the installer builder.
  const verificationKey = randomBytes(32).toString("hex");
  await runCommand(host, ["run", "package:installer", "--", product], {
    ...process.env,
    YOMNI_PACKAGE_OUTPUT: installerOutput,
    YOMNI_RELEASE_VERIFICATION_KEY: verificationKey,
  });
  const installer = join(
    installerOutput,
    `${productBrand.installerPrefix}-${version}-x64.exe`,
  );
  const integrity = JSON.parse(
    await readFile(join(installerOutput, "integrity.json"), "utf8"),
  );
  const { inspection, authentication } = integrity;
  if (
    integrity.passed !== true ||
    integrity.installer !== installer ||
    inspection?.installer !== installer ||
    authentication !==
      createHmac("sha256", verificationKey)
        .update(JSON.stringify(inspection))
        .digest("hex")
  )
    throw new Error("Installer verification result does not match this build");
  assertBundledSubset(inspection.inventory.lock, result.bundledLock);
  return { installer, expectedLock: result.bundledLock, inspection };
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
    if (
      ![
        "--publish",
        "--installer",
        "--notes",
        "--skip-checks",
        "--sync-cnb",
      ].includes(arg)
    )
      throw new Error(`Unknown release option: ${arg}`);
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("The desktop release command currently builds Windows x64");
  const { version } = JSON.parse(
    await readFile(join(host, "package.json"), "utf8"),
  );
  const api = await releaseApi();
  api.compareAppVersions(version, version);
  const gh = process.env.YOMNI_GH_COMMAND || "gh";
  const cnb = cnbCommand(api);
  const sync = value("--sync-cnb");
  if (sync) {
    if (args.length !== 2)
      throw new Error(
        "--sync-cnb requires only the preserved release directory",
      );
    const output = resolve(sync);
    const latest = JSON.parse(
      (
        await exec(gh, ["api", "repos/ezerror/yomni/releases/latest"], {
          windowsHide: true,
        })
      ).stdout,
    );
    const recovered = await recoverRelease(api, output, latest);
    await mirrorRelease(api, { ...recovered, directory: output }, cnb);
    console.log(`Verified CNB mirror for v${recovered.metadata.version}`);
    return { output, metadata: recovered.metadata, published: true };
  }
  const noteFile = value("--notes");
  const notes = noteFile
    ? await readFile(resolve(noteFile), "utf8")
    : releaseNotes(
        await readFile(
          resolve(root, "../yomni-docs/releases/yomni/RELEASE_NOTES_ZH.md"),
          "utf8",
        ),
        version,
      );
  if (!notes.trim()) throw new Error("Release notes are empty");
  if (notes.length > api.APP_RELEASE_NOTES_MAX_LENGTH) {
    const action = noteFile
      ? "Shorten the file passed with --notes."
      : `Use a shorter v${version} section or pass --notes <file>.`;
    throw new Error(
      `Release notes have ${notes.length} characters. The update feed limit is ${api.APP_RELEASE_NOTES_MAX_LENGTH}. ${action}`,
    );
  }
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
  const distributionTarget = source;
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
      !/^(https:\/\/github\.com\/|git@github\.com:)ezerror\/(?:yomni|yomni)(?:\.git)?$/.test(
        origin,
      )
    )
      throw new Error("Publish from the official source repository");
    await exec(gh, ["auth", "status"], { windowsHide: true });
    try {
      const latest = JSON.parse(
        (
          await exec(gh, ["api", "repos/ezerror/yomni/releases/latest"], {
            windowsHide: true,
          })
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
        await exec(gh, ["api", `repos/ezerror/yomni/git/ref/heads/${branch}`], {
          windowsHide: true,
        })
      ).stdout,
    ).object.sha;
    if (source !== remote)
      throw new Error("Push the reviewed source commit before publishing");
    await preflightCnb(api, version, cnb);
  }
  let installer = value("--installer");
  let expectedLock;
  let inspection;
  const releaseRoot = join(host, "release");
  await mkdir(releaseRoot, { recursive: true });
  const output = await mkdtemp(
    join(releaseRoot, `app-release-${version}-${Date.now()}-`),
  );
  if (!installer) {
    if (skipChecks)
      console.log(
        "Release checks skipped by explicit --skip-checks; building and verifying release assets.",
      );
    else await run(root, ["run", "check:release"]);
    ({ installer, expectedLock, inspection } = await buildReleaseInstaller(
      output,
      version,
    ));
  }
  installer = resolve(installer);
  if (!expectedLock) {
    const lock = JSON.parse(
      await readFile(join(host, "plugin-packages/lock.json"), "utf8"),
    );
    const { parse } = require("yaml");
    const config = parse(
      await readFile(join(host, "config/default.yml"), "utf8"),
    );
    expectedLock = selectBundledPlugins(
      lock,
      config,
      (await bundledSkillCatalog()).map((skill) => skill.id),
    );
  }
  const selected = expectedLock.plugins;
  const metadata = await releaseMetadata(
    {
      installer,
      version,
      notes,
      expectedLock,
    },
    inspection,
  );
  const releaseAssets = await writeReleaseAssets(output, installer, metadata);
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
        repository: "ezerror/yomni",
      },
      null,
      2,
    ),
  );
  if (publish) {
    releaseAssets.push(await describeAsset(output, "provenance.json"));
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
    await exec(
      gh,
      [
        "release",
        "create",
        `v${version}`,
        ...releaseAssets.map((asset) => asset.file),
        "--repo",
        "ezerror/yomni",
        "--target",
        distributionTarget,
        "--title",
        `Yomni v${version}`,
        "--notes-file",
        join(output, "release-notes.md"),
        "--draft",
      ],
      { windowsHide: true, timeout: 30 * 60 * 1000 },
    );
    const published = releaseDraft(
      JSON.parse(
        (
          await exec(gh, ["api", "repos/ezerror/yomni/releases?per_page=100"], {
            windowsHide: true,
            maxBuffer: 4 * 1024 * 1024,
          })
        ).stdout,
      ),
      `v${version}`,
      distributionTarget,
    );
    verifyGithubAssets(published, releaseAssets);
    await exec(
      gh,
      [
        "release",
        "edit",
        `v${version}`,
        "--repo",
        "ezerror/yomni",
        "--draft=false",
        "--latest",
      ],
      { windowsHide: true },
    );
    try {
      await mirrorRelease(
        api,
        { metadata, assets: releaseAssets, directory: output },
        cnb,
      );
    } catch (error) {
      throw new Error(
        `GitHub v${version} is public. CNB sync or verification failed. Retry with npm run release:app -- --sync-cnb "${output}"`,
        { cause: error },
      );
    }
  }
  console.log(`${publish ? "Published" : "Local release prepared"}: ${output}`);
  return { output, metadata, published: publish };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await releaseApplication();
