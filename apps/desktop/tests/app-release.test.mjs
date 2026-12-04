import {
  productFixture,
  installerFixture,
} from "./fixtures/bundled-product.mjs";
import { expect, it } from "vitest";
import { createHash, createHmac } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  buildReleaseInstaller,
  createReleaseMetadata,
  releaseApplication,
  releaseNotes,
  releaseApi,
  releaseDraft,
  writeReleaseAssets,
} from "../../../tools/app-release.mjs";

it("rejects a replaced installer and preserves any previously verified assets", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-release-copy-"));
  try {
    const filename = "Yomni-Setup-0.1.0-x64.exe";
    const installer = join(root, filename);
    const output = join(root, "output");
    const releaseFeed = join(output, "app-release-yomni.json");
    const shipped = join(output, filename);
    const verified = Buffer.from("verified");
    const replacement = Buffer.from("modified");
    expect(replacement.length).toBe(verified.length);
    const metadata = {
      assets: [
        {
          filename,
          bytes: verified.length,
          sha256: createHash("sha256").update(verified).digest("hex"),
        },
      ],
    };
    await writeFile(installer, replacement);
    await expect(
      writeReleaseAssets(output, installer, metadata),
    ).rejects.toThrow(
      "Installer copy does not match the verified release metadata",
    );
    expect(await readdir(output)).toEqual([]);

    await writeFile(installer, verified);
    await writeReleaseAssets(output, installer, metadata);
    const originalFeed = await readFile(releaseFeed);
    await writeFile(installer, "");
    await expect(
      writeReleaseAssets(output, installer, metadata),
    ).rejects.toThrow(
      "Installer copy does not match the verified release metadata",
    );
    expect(await readFile(shipped)).toEqual(verified);
    expect(await readFile(releaseFeed)).toEqual(originalFeed);
    expect((await readdir(output)).sort()).toEqual(
      [filename, "app-release-yomni.json"].sort(),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.runIf(process.platform === "win32" && process.arch === "x64")(
  "rejects oversized release notes before trying to read an installer",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-release-notes-"));
    try {
      const notes = join(root, "notes.md");
      await writeFile(notes, "更".repeat(50_001));
      await expect(
        releaseApplication([
          "--installer",
          join(root, "missing.exe"),
          "--notes",
          notes,
        ]),
      ).rejects.toThrow(
        "Release notes have 50001 characters. The update feed limit is 50000. Shorten the file passed with --notes.",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("passes each release's own portable build to its installer", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-release-builds-"));
  try {
    const version = "0.1.0";
    const outputs = [join(root, "first"), join(root, "second")];
    const locks = outputs.map((_, index) => ({
      format: 2,
      plugins: [{ id: "yomni.fixture", generation: String(index) }],
    }));
    const build = (output, index, tamper) =>
      buildReleaseInstaller(output, version, async (_cwd, args, env) => {
        const destination = env.YOMNI_PACKAGE_OUTPUT;
        const product = join(output, "portable", "product");
        if (args[1] === "package:desktop") {
          expect(destination).toBe(dirname(product));
          await mkdir(join(product, "resources/app"), { recursive: true });
          await writeFile(
            join(product, "resources/app/package.json"),
            JSON.stringify({ version }),
          );
          await writeFile(
            join(destination, "result.json"),
            JSON.stringify({
              format: "portable-directory",
              paths: [product],
              bundledLock: locks[index],
            }),
          );
          return;
        }
        expect(args).toEqual(["run", "package:installer", "--", product]);
        expect(destination).toBe(join(output, "installer"));
        await mkdir(destination);
        const installer = join(destination, `Yomni-Setup-${version}-x64.exe`);
        const inspection = {
          installer,
          sha256: createHash("sha256").update("fixture").digest("hex"),
          bytes: 7,
          inventory: {
            lock: tamper === "lock" ? locks[1 - index] : locks[index],
          },
        };
        const authentication = createHmac(
          "sha256",
          env.YOMNI_RELEASE_VERIFICATION_KEY,
        )
          .update(JSON.stringify(inspection))
          .digest("hex");
        if (tamper === "report") inspection.bytes++;
        await writeFile(
          join(destination, "integrity.json"),
          JSON.stringify({
            passed: true,
            installer,
            inspection,
            authentication,
          }),
        );
      });
    expect(
      await Promise.all(outputs.map((output, index) => build(output, index))),
    ).toMatchObject(
      outputs.map((output, index) => ({
        installer: join(output, "installer", "Yomni-Setup-0.1.0-x64.exe"),
        expectedLock: locks[index],
      })),
    );
    await expect(build(join(root, "modified"), 0, "report")).rejects.toThrow(
      "verification result does not match this build",
    );
    await expect(build(join(root, "wrong-lock"), 0, "lock")).rejects.toThrow(
      "entry differs from source lock",
    );
    await expect(
      buildReleaseInstaller(
        join(root, "third"),
        version,
        async (_cwd, args, env) => {
          expect(args[1]).toBe("package:desktop");
          await mkdir(env.YOMNI_PACKAGE_OUTPUT, { recursive: true });
          await writeFile(
            join(env.YOMNI_PACKAGE_OUTPUT, "result.json"),
            JSON.stringify({
              format: "portable-directory",
              paths: [join(outputs[0], "portable", "product")],
              bundledLock: locks[0],
            }),
          );
        },
      ),
    ).rejects.toThrow("points outside this build");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("extracts versioned Chinese notes and excludes internal commit bookkeeping", () => {
  expect(
    releaseNotes(
      "# 记录\n## 未发布\n### 新功能\n- 新入口。提交主题：feat(update): entry\n## v0.0.1\n旧版本",
      "0.1.0",
    ),
  ).toContain("新入口");
  expect(
    releaseNotes("## v0.1.0\n发布内容\n## 未发布\n未来版本", "0.1.0"),
  ).toBe("发布内容");
  expect(
    releaseNotes("## 未发布\n内容。提交主题：internal", "0.1.0"),
  ).not.toContain("internal");
  expect(() => releaseNotes("# empty", "0.1.0")).toThrow();
});
it.runIf(process.platform === "win32")(
  "generates runtime-validated metadata from the actual installer and rejects partial installers",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-app-release-"));
    try {
      const api = await releaseApi();
      const fixture = await productFixture(root, api.HOST_CAPABILITIES);
      const installer = await installerFixture(fixture);
      const notes = "更".repeat(50_000);
      const result = await createReleaseMetadata({
        installer,
        version: "0.1.0",
        notes,
        expectedLock: fixture.lock,
      });
      expect(result.notes.zhCN).toBe(notes);
      expect(result.repository).toBe(api.APP_REPOSITORY);
      expect(result.repository).toBe("ezerror/yomni");
      expect(result.assets[0].sha256).toHaveLength(64);
      expect(result.capabilities["yomni.plugin.api"]).toBe(1);
      const output = join(root, "release-assets");
      const assets = await writeReleaseAssets(output, installer, result);
      expect(assets).toHaveLength(2);
      const canonical = JSON.parse(
        await readFile(join(output, "app-release-yomni.json"), "utf8"),
      );
      expect(api.parseAppRelease(canonical)).toEqual(result);
      expect(assets.map((asset) => asset.name)).toEqual([
        "Yomni-Setup-0.1.0-x64.exe",
        "app-release-yomni.json",
      ]);
      expect(await readFile(join(output, result.assets[0].filename))).toEqual(
        await readFile(installer),
      );
      await writeFile(installer, "interrupted");
      // An externally supplied installer may come alongside old builder evidence.
      await writeFile(
        join(dirname(installer), "integrity.json"),
        JSON.stringify({
          passed: true,
          installer,
          sha256: result.assets[0].sha256,
        }),
      );
      await expect(
        createReleaseMetadata({
          installer,
          version: "0.1.0",
          notes: "内容",
          expectedLock: fixture.lock,
        }),
      ).rejects.toThrow("incomplete");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("selects the owned draft from release listings before its tag is published", () => {
  const draft = {
    id: 123,
    tag_name: "v0.1.1",
    draft: true,
    prerelease: false,
    target_commitish: "main",
    assets: [],
  };
  expect(
    releaseDraft(
      [{ ...draft, tag_name: "v0.1.0", draft: false }, draft],
      "v0.1.1",
      "main",
    ),
  ).toBe(draft);
  expect(() => releaseDraft([], "v0.1.1", "main")).toThrow();
  expect(() =>
    releaseDraft([{ ...draft, draft: false }], "v0.1.1", "main"),
  ).toThrow();
  expect(() => releaseDraft([draft, draft], "v0.1.1", "main")).toThrow();
  expect(() => releaseDraft([draft], "v0.1.1", "other")).toThrow();
});
