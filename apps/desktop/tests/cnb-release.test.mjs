import { it, expect, vi, afterEach } from "vitest";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseApi, releaseApplication } from "../../../tools/app-release.mjs";
import {
  describeAsset,
  mirrorRelease,
  preflightCnb,
  recoverRelease,
} from "../../../tools/cnb-release.mjs";

const api = await releaseApi();
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

function record(n, extra = {}) {
  const version = "0.1." + n;
  return {
    id: String(n),
    tag_name: "v" + version,
    name: "Yomni v" + version,
    draft: false,
    prerelease: false,
    is_latest: false,
    body: "notes",
    assets: [
      { name: "Yomni-Setup-" + version + "-x64.exe" },
      { name: "app-release-yomni.json" },
      { name: "provenance.json" },
    ],
    ...extra,
  };
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "yomni-cnb-"));
  roots.push(directory);
  const assets = [];
  const files = record(40).assets;
  for (const { name } of files) {
    await writeFile(join(directory, name), "data " + name);
    assets.push(await describeAsset(directory, name));
  }
  const metadata = { version: "0.1.40", notes: { zhCN: "notes" } };
  await writeFile(join(directory, "release-notes.md"), metadata.notes.zhCN);
  const releases = Array.from({ length: 31 }, (_, i) => record(i + 1));
  releases.unshift(
    record(32, { draft: true }),
    record(33, { prerelease: true }),
    record(34, { name: "unmanaged" }),
    record(35, { assets: [] }),
  );
  const calls = [],
    deleted = [],
    uploads = new Map();
  let selected;
  const run = async (command, ...args) => {
    calls.push(command);
    const value = (name) => args[args.indexOf("--" + name) + 1];
    const id = value("release-id");
    switch (command) {
      case "list-releases": {
        const start = (Number(value("page")) - 1) * 30;
        return releases
          .slice(start, start + 30)
          .map(({ assets, ...summary }) => summary);
      }
      case "post-release": {
        expect(args).toContain("--draft");
        expect(value("tag-name")).toBe("v0.1.40");
        expect(await readFile(value("body-file"), "utf8")).toBe("notes");
        const draft = record(40, { draft: true, assets: [] });
        releases.unshift(draft);
        return draft;
      }
      case "get-release-by-id":
        return releases.find((r) => r.id === id);
      case "post-release-asset-upload-url": {
        selected = value("asset-name");
        return {
          upload_url: "https://storage.example/" + selected,
          verify_url:
            "https://api.cnb.cool/yomni-releases/yomni/-/releases/40/asset-upload-confirmation/demo/folder/" +
            selected,
        };
      }
      case "post-release-asset-upload-confirmation": {
        expect(value("asset-path")).toBe("folder/" + selected);
        expect(value("upload-token")).toBe("demo");
        releases[0].assets.push({
          name: selected,
          size: uploads.get(selected).length,
        });
        break;
      }
      case "patch-release": {
        expect(releases[0].assets).toHaveLength(3);
        expect(JSON.parse(value("data"))).toEqual({
          draft: false,
          make_latest: "true",
        });
        Object.assign(releases[0], { draft: false, is_latest: true });
        break;
      }
      case "delete-release":
        deleted.push(id);
        break;
      default:
        throw new Error(command);
    }
  };
  const request = vi.fn(async (url, init) => {
    if (init.method === "PUT") {
      expect(init.headers).toBeUndefined();
      uploads.set(selected, Buffer.from(await init.body.arrayBuffer()));
      return new Response(null);
    }
    expect(releases[0].is_latest).toBe(true);
    return new Response(uploads.get(String(url).split("/").pop()));
  });
  return {
    data: { metadata, directory, assets },
    request,
    run,
    calls,
    deleted,
    releases,
    uploads,
  };
}

it("publishes one complete draft, checks public downloads, prunes only older managed mirrors across pages", async () => {
  const { data, request, run, calls, deleted } = await fixture();
  await mirrorRelease(api, data, run, request);
  expect(request).toHaveBeenCalledTimes(6);
  expect(deleted).toEqual(["2", "1"]);
  expect(calls.filter((c) => c === "post-release")).toHaveLength(1);
  expect(calls.filter((c) => c === "patch-release")).toHaveLength(1);
});

it("continues an interrupted draft and verifies an already published release without replacing any files", async () => {
  const { data, request, run, calls, deleted, releases } = await fixture();
  const upload = request.getMockImplementation();
  request
    .mockImplementationOnce(upload)
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(mirrorRelease(api, data, run, request)).rejects.toThrow("503");
  expect(releases[0].draft).toBe(true);
  expect(releases[0].assets).toHaveLength(1);
  expect(deleted).toEqual([]);
  await mirrorRelease(api, data, run, request);
  expect(
    calls.filter((c) => c === "post-release-asset-upload-url"),
  ).toHaveLength(4);
  calls.length = 0;
  request.mockResolvedValueOnce(new Response("bad"));
  deleted.length = 0;
  await expect(mirrorRelease(api, data, run, request)).rejects.toThrow(
    /checksum/,
  );
  expect(calls.some((c) => /^(post|patch|delete)/.test(c))).toBe(false);
  expect(deleted).toEqual([]);
});

it("refuses to republish a conflicting version or overwrite a changed draft", async () => {
  const { data, request, run, calls, releases } = await fixture();
  releases.unshift(record(41));
  await expect(preflightCnb(api, "0.1.40", run)).rejects.toThrow(/newer/);
  releases[0] = record(40, { draft: true, body: "other notes" });
  await expect(preflightCnb(api, "0.1.40", run)).rejects.toThrow(/Conflicting/);
  await expect(mirrorRelease(api, data, run, request)).rejects.toThrow(
    /identity/,
  );
  expect(calls.every((c) => /^(list|get)/.test(c))).toBe(true);
});

it("allows recovery only from the current GitHub files, including provenance", async () => {
  const {
    data: { directory, assets, metadata },
  } = await fixture();
  const { name, bytes, sha256 } = assets[0];
  const feed = {
    ...metadata,
    format: 1,
    repository: api.APP_REPOSITORY,
    channel: "stable",
    publishedAt: new Date().toISOString(),
    capabilities: {},
    bundledPlugins: [],
    assets: [
      {
        platform: "win32-x64",
        filename: name,
        bytes,
        sha256,
        url:
          "https://github.com/ezerror/yomni/releases/download/v0.1.40/" + name,
      },
    ],
  };
  await writeFile(assets[1].file, JSON.stringify(feed));
  assets[1] = await describeAsset(directory, assets[1].name);
  const gh = record(40, {
    assets: assets.map((a) => ({
      name: a.name,
      size: a.bytes,
      digest: "sha256:" + a.sha256,
    })),
  });
  expect((await recoverRelease(api, directory, gh)).metadata).toEqual(feed);
  await writeFile(assets[2].file, "changed");
  await expect(recoverRelease(api, directory, gh)).rejects.toThrow(
    /provenance/,
  );
  await expect(recoverRelease(api, directory, record(41))).rejects.toThrow(
    /latest/,
  );
  await expect(
    releaseApplication(["--sync-cnb", directory, "--publish"]),
  ).rejects.toThrow(/only/);
});
