import { z } from "zod";
import type { AppRelease } from "@yomni/contracts/updates";
export const APP_REPOSITORY = "ezerror/yomni";
export const APP_UPDATE_FEED = `https://github.com/${APP_REPOSITORY}/releases/latest/download/app-release-yomni.json`;
export const CNB_REPOSITORY = "yomni-releases/yomni";
export const CNB_RELEASES = `https://cnb.cool/${CNB_REPOSITORY}/-/releases`;
export const CNB_UPDATE_FEED = `${CNB_RELEASES}/latest/download/app-release-yomni.json`;
export const APP_RELEASE_NOTES_MAX_LENGTH = 50_000;
const version = z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const releaseNote = z.string().max(APP_RELEASE_NOTES_MAX_LENGTH);
const releaseSchema = z
  .object({
    format: z.literal(1),
    repository: z.literal(APP_REPOSITORY),
    channel: z.literal("stable"),
    version,
    publishedAt: z.string().datetime(),
    notes: z
      .object({
        zhCN: releaseNote,
        en: releaseNote.optional(),
      })
      .strict(),
    capabilities: z.record(
      z.string().max(160),
      z.number().int().min(1).max(10000),
    ),
    bundledPlugins: z
      .array(
        z
          .object({ id: z.string().regex(/^[a-z][a-z0-9.-]*$/), version })
          .strict(),
      )
      .max(128),
    assets: z
      .array(
        z
          .object({
            platform: z.literal("win32-x64"),
            filename: z.string().max(160),
            url: z.string().max(2048),
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
            bytes: z
              .number()
              .int()
              .min(1)
              .max(1024 * 1024 * 1024),
          })
          .strict(),
      )
      .min(1)
      .max(8),
  })
  .strict();
export function parseAppRelease(input: unknown): AppRelease {
  const result = releaseSchema.parse(input);
  if (
    new Set(result.bundledPlugins.map((plugin) => plugin.id)).size !==
    result.bundledPlugins.length
  )
    throw new Error("Duplicate bundled plugin identity");
  if (result.assets.length !== 1) throw new Error("Duplicate update platform");
  for (const asset of result.assets) {
    const filename = asset.filename;
    if (
      ![`Yomni-Setup-${result.version}-x64.exe`].includes(filename) ||
      asset.url !==
        `https://github.com/${result.repository}/releases/download/v${result.version}/${filename}`
    )
      throw new Error(
        "Update asset must belong to the official versioned release",
      );
  }
  return result;
}
export function compareAppVersions(a: string, b: string): number {
  version.parse(a);
  version.parse(b);
  const aa = a.split(".").map(Number),
    bb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i]! - bb[i]!;
  return 0;
}
export function trustedUpdateUrl(url: string, source = APP_UPDATE_FEED): void {
  const value = new URL(url);
  if (
    value.protocol !== "https:" ||
    value.username ||
    value.password ||
    value.port ||
    (source === CNB_UPDATE_FEED
      ? !(
          value.href.startsWith(CNB_RELEASES + "/") ||
          value.hostname === "asset.cnb.cool"
        )
      : ![
          "github.com",
          "release-assets.githubusercontent.com",
          "objects.githubusercontent.com",
        ].includes(value.hostname))
  )
    throw new Error("Untrusted update download address");
}
