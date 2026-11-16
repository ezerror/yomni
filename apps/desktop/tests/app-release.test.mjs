import {
  productFixture,
  installerFixture,
} from "./fixtures/bundled-product.mjs";
import { expect, it } from "vitest";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createReleaseMetadata,
  releaseNotes,
  releaseApi,
  releaseDraft,
  writeReleaseAssets,
} from "../../../tools/app-release.mjs";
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
      const result = await createReleaseMetadata({
        installer,
        version: "0.1.0",
        notes: "初次发布",
        expectedLock: fixture.lock,
      });
      expect(result.repository).toBe(api.APP_REPOSITORY);
      expect(result.repository).toBe("ezerror/yomni");
      expect(result.assets[0].sha256).toHaveLength(64);
      expect(result.capabilities["yomni.plugin.api"]).toBe(1);
      const output = join(root, "release-assets");
      const assets = await writeReleaseAssets(output, installer, result);
      expect(assets).toHaveLength(4);
      const legacy = JSON.parse(
        await readFile(join(output, "app-release.json"), "utf8"),
      );
      const canonical = JSON.parse(
        await readFile(join(output, "app-release-yomni.json"), "utf8"),
      );
      expect(api.parseAppRelease(legacy).assets[0].filename).toBe(
        "PAL-Setup-0.1.0-x64.exe",
      );
      expect(api.parseAppRelease(canonical)).toEqual(result);
      expect(legacy.repository).toBe("ezerror/pal");
      expect(legacy.assets[0].url).toContain(
        "https://github.com/ezerror/pal/releases/download/",
      );
      expect(legacy.assets[0].url.endsWith("/PAL-Setup-0.1.0-x64.exe")).toBe(
        true,
      );
      expect(await readFile(join(output, legacy.assets[0].filename))).toEqual(
        await readFile(installer),
      );
      expect(assets[0].sha256).toBe(assets[1].sha256);
      await writeFile(installer, "interrupted");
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
