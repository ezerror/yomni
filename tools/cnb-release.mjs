import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, openAsBlob } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const feedName = "app-release-yomni.json";
const retention = 30;

function names(version) {
  return [`Yomni-Setup-${version}-x64.exe`, feedName, "provenance.json"];
}

export async function describeAsset(directory, name) {
  const file = join(directory, name);
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { name, file, bytes, sha256: hash.digest("hex") };
}

export function verifyGithubAssets(release, assets) {
  for (const expected of assets) {
    const asset = release.assets.find((item) => item.name === expected.name);
    if (
      !asset ||
      asset.size !== expected.bytes ||
      asset.digest !== "sha256:" + expected.sha256
    )
      throw new Error(`GitHub asset verification failed for ${expected.name}`);
  }
}

// Recovery uses only the preserved, byte-identical files of the current public
// GitHub release. Never create a second GitHub release or rebuild the installer.
export async function recoverRelease(api, directory, latest) {
  const metadata = api.parseAppRelease(
    JSON.parse(await readFile(join(directory, feedName), "utf8")),
  );
  const { version } = metadata;
  if (latest.draft || latest.prerelease || latest.tag_name !== "v" + version)
    throw new Error("Only the latest stable GitHub release can be mirrored");
  const assets = await Promise.all(
    names(version).map((name) => describeAsset(directory, name)),
  );
  verifyGithubAssets(latest, assets);
  if (
    assets[0].sha256 !== metadata.assets[0].sha256 ||
    assets[0].bytes !== metadata.assets[0].bytes
  )
    throw new Error("Installer does not match release feed");
  return { metadata, assets };
}

export function cnbCommand(api) {
  return async (command, ...args) => {
    // The official CLI handles device login and refresh. Never print child
    // errors: upload confirmation arguments may contain a temporary URL token.
    let result;
    try {
      const { stdout } = await exec(
        process.execPath,
        [
          require.resolve("@cnbcool/cnb-cli/bin/cnb.js"),
          "releases",
          command,
          "--repo",
          api.CNB_REPOSITORY,
          "--verbose",
          ...args,
        ],
        {
          windowsHide: true,
          timeout: 60000,
          maxBuffer: 16 * 1024 * 1024,
          env: { ...process.env, CNB_API_ENDPOINT: "https://api.cnb.cool" },
        },
      );
      result = JSON.parse(stdout);
    } catch {
      throw new Error(
        `CNB ${command} failed. Check connectivity and run npm run release:cnb-login with release write access.`,
      );
    }
    if (!(result.status >= 200 && result.status < 300))
      throw new Error(`CNB ${command} failed (HTTP ${result.status})`);
    return result.data;
  };
}

async function listAll(run) {
  const releases = [];
  const ids = new Set();
  for (let page = 1; ; page++) {
    const items = await run(
      "list-releases",
      "--page",
      String(page),
      "--page-size",
      "30",
    );
    if (items === null && page > 1) return releases;
    if (!Array.isArray(items)) throw new Error("Unexpected CNB release list");
    if (!items.length) return releases;
    for (const item of items) {
      if (!item.id || ids.has(item.id))
        throw new Error("Inconsistent CNB release list");
      releases.push(item);
      ids.add(item.id);
    }
  }
}

function stableVersion(release) {
  if (
    release.draft ||
    release.prerelease ||
    !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(release.tag_name)
  )
    return;
  return release.tag_name.slice(1);
}

function namedMirror(release) {
  const version = stableVersion(release);
  return version && release.name === "Yomni v" + version;
}

function managed(release) {
  const version = stableVersion(release);
  return (
    namedMirror(release) &&
    release.assets?.length === 3 &&
    names(version).every((name) =>
      release.assets.some((asset) => asset.name === name),
    )
  );
}

export async function preflightCnb(api, version, run, recover = false) {
  const releases = await listAll(run);
  for (const release of releases) {
    const current = stableVersion(release);
    if (current && api.compareAppVersions(current, version) > 0)
      throw new Error("CNB already has a newer release");
  }
  const matches = releases.filter((item) => item.tag_name === "v" + version);
  if (
    matches.length > 1 ||
    (matches.length &&
      (!recover ||
        matches[0].prerelease ||
        matches[0].name !== "Yomni v" + version))
  )
    throw new Error("Conflicting CNB release or draft");
  return matches[0];
}

function checkAssets(release, assets, partial = false) {
  const files = release.assets ?? [];
  const seen = new Set();
  for (const file of files) {
    const expected = assets.find((item) => item.name === file.name);
    if (
      !expected ||
      seen.has(file.name) ||
      file.size !== expected.bytes ||
      (file.hash_algo?.toLowerCase().replace("-", "") === "sha256" &&
        file.hash_value?.toLowerCase() !== expected.sha256)
    )
      throw new Error("CNB release asset conflict");
    seen.add(file.name);
  }
  if (!partial && seen.size !== assets.length)
    throw new Error("Incomplete CNB release");
  return seen;
}

async function upload(run, request, id, asset) {
  const { upload_url, verify_url } = await run(
    "post-release-asset-upload-url",
    "--release-id",
    id,
    "--asset-name",
    asset.name,
    "--size",
    String(asset.bytes),
    "--ttl",
    "0",
  );
  const target = new URL(upload_url);
  const confirmation = new URL(verify_url, "https://api.cnb.cool");
  const marker = `/releases/${id}/asset-upload-confirmation/`;
  const [, suffix] = confirmation.pathname.split(marker);
  const separator = suffix?.indexOf("/");
  if (
    target.protocol !== "https:" ||
    !suffix ||
    separator < 1 ||
    !suffix.slice(separator + 1)
  )
    throw new Error("Invalid CNB upload instructions");
  const response = await request(target, {
    method: "PUT",
    body: await openAsBlob(asset.file),
    redirect: "error",
    signal: AbortSignal.timeout(30 * 60 * 1000),
  });
  await response.body?.cancel();
  if (!response.ok)
    throw new Error(
      `CNB upload failed for ${asset.name} (HTTP ${response.status})`,
    );
  await run(
    "post-release-asset-upload-confirmation",
    "--release-id",
    id,
    "--upload-token",
    suffix.slice(0, separator),
    "--asset-path",
    suffix.slice(separator + 1),
    "--ttl",
    "0",
  );
}

async function verifyPublicAsset(api, request, url, asset) {
  const signal = AbortSignal.timeout(10 * 60 * 1000);
  for (let i = 0; i < 6; i++) {
    api.trustedUpdateUrl(url, api.CNB_UPDATE_FEED);
    const response = await request(url, {
      redirect: "manual",
      signal,
      headers: { "Cache-Control": "no-cache" },
    });
    if (response.status === 200 && response.body) {
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > asset.bytes) throw new Error("Oversized CNB release asset");
        hash.update(chunk);
      }
      if (bytes === asset.bytes && hash.digest("hex") === asset.sha256) return;
      throw new Error(`CNB checksum mismatch for ${asset.name}`);
    }
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status))
      break;
    url = new URL(location, url).href;
  }
  throw new Error(`CNB public download failed for ${asset.name}`);
}

export async function verifyPublicMirror(
  api,
  version,
  assets,
  request = fetch,
) {
  for (const asset of assets) {
    const url =
      asset.name === feedName
        ? api.CNB_UPDATE_FEED
        : `${api.CNB_RELEASES}/download/v${version}/${asset.name}`;
    await verifyPublicAsset(api, request, url, asset);
  }
}

async function prune(api, run, version) {
  const releases = (await listAll(run))
    .filter(namedMirror)
    .sort((a, b) => api.compareAppVersions(stableVersion(b), stableVersion(a)));
  if (releases[0]?.tag_name !== "v" + version || !releases[0].is_latest)
    throw new Error("CNB latest release changed; cleanup skipped");
  if (releases.length <= retention) return;
  // List responses may omit asset details. Only count complete mirrors, and
  // re-read each deletion candidate immediately before removing it.
  let retained = 0;
  for (const item of releases) {
    if (retained < retention) {
      const details = item.assets?.length
        ? item
        : await run("get-release-by-id", "--release-id", item.id);
      if (managed(details)) retained++;
      continue;
    }
    const current = await run("get-release-by-id", "--release-id", item.id);
    if (
      current.is_latest === false &&
      current.id === item.id &&
      current.tag_name === item.tag_name &&
      managed(current)
    )
      await run("delete-release", "--release-id", item.id);
  }
}

export async function mirrorRelease(
  api,
  { metadata, assets, directory },
  run = cnbCommand(api),
  request = fetch,
) {
  const { version } = metadata;
  const notes = metadata.notes.zhCN;
  let release = await preflightCnb(api, version, run, true);
  if (!release) {
    const file = join(directory, "release-notes.md");
    if ((await readFile(file, "utf8")) !== notes)
      throw new Error("Release notes changed");
    release = await run(
      "post-release",
      "--tag-name",
      "v" + version,
      "--target-commitish",
      "main",
      "--name",
      "Yomni v" + version,
      "--draft",
      "--make-latest",
      "false",
      "--body-file",
      file,
    );
    if (!release.draft) throw new Error("Expected an unpublished CNB draft");
  }
  const id = release.id;
  const inspect = async () => {
    const record = await run("get-release-by-id", "--release-id", id);
    if (
      record.id !== id ||
      record.tag_name !== "v" + version ||
      record.prerelease ||
      record.name !== "Yomni v" + version ||
      record.body?.replaceAll("\r\n", "\n").trim() !==
        notes.replaceAll("\r\n", "\n").trim()
    )
      throw new Error("Unexpected CNB release identity or notes");
    return record;
  };
  release = await inspect();
  if (release.draft) {
    const existing = checkAssets(release, assets, true);
    for (const asset of assets)
      if (!existing.has(asset.name)) await upload(run, request, id, asset);
    release = await inspect();
    if (!release.draft) throw new Error("CNB draft changed during upload");
    checkAssets(release, assets);
    await run(
      "patch-release",
      "--release-id",
      id,
      "--data",
      JSON.stringify({ draft: false, make_latest: "true" }),
    );
    release = await inspect();
  }
  if (release.draft || !release.is_latest)
    throw new Error("CNB release is not public and latest");
  checkAssets(release, assets);
  await verifyPublicMirror(api, version, assets, request);
  await prune(api, run, version);
}
