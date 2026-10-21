import { expect, it } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import {
  createReleaseMetadata,
  releaseNotes,
  releaseApi,
  releaseDraft,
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
it("generates runtime-validated metadata and rejects partial installers", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-app-release-"));
  try {
    const data = Buffer.from("application"),
      inventory = Buffer.from("inventory"),
      header = Buffer.alloc(32);
    Buffer.from("377abcaf271c0004", "hex").copy(header);
    header.writeBigUInt64LE(BigInt(data.length), 12);
    header.writeBigUInt64LE(BigInt(inventory.length), 20);
    header.writeUInt32LE(crc32(inventory), 28);
    header.writeUInt32LE(crc32(header.subarray(12)), 8);
    const installer = join(root, "Modera-Setup-0.1.0-x64.exe");
    await writeFile(
      installer,
      Buffer.concat([Buffer.from("MZfixture"), header, data, inventory]),
    );
    const api = await releaseApi();
    const result = await createReleaseMetadata({
      installer,
      version: "0.1.0",
      notes: "初次发布",
      bundledPlugins: [],
      capabilities: api.HOST_CAPABILITIES,
    });
    expect(result.repository).toBe(api.APP_REPOSITORY);
    expect(result.assets[0].sha256).toHaveLength(64);
    expect(result.capabilities["pal.plugin.api"]).toBe(1);
    await writeFile(installer, "interrupted");
    await expect(
      createReleaseMetadata({
        installer,
        version: "0.1.0",
        notes: "内容",
        bundledPlugins: [],
        capabilities: {},
      }),
    ).rejects.toThrow("incomplete");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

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
