import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { PluginManifest } from "@yomni/contracts";
import { MarketCover } from "../ui/MarketCover";
import { coverArtwork } from "../ui/market-cover-art";

const manifest: PluginManifest = {
  id: "example.notes",
  name: "Notes",
  version: "1.0.0",
  apiVersion: 1,
  main: "index.js",
  permissions: [],
};

function render(overrides: Partial<PluginManifest>, installedBanner?: string) {
  return renderToStaticMarkup(
    createElement(MarketCover, {
      manifest: { ...manifest, ...overrides },
      installedBanner,
    }),
  );
}

it("prefers the catalog banner and falls back to installed artwork without fetching remote files", () => {
  const banner = "data:image/png;base64,AAAA";
  const installed = "data:image/webp;base64,AQID";
  const remote = "https://example.com/preview.png";
  const output = render({ banner }, installed);
  expect(output).toContain(banner);
  expect(output).not.toContain(installed);
  expect(render({}, installed)).toContain(installed);
  expect(render({ banner: remote }, installed)).toContain(installed);
  expect(render({ icon: remote }, remote)).not.toContain(remote);
});

it("derives the same cover from legacy and current workbench declarations", () => {
  const legacy = coverArtwork({
    ...manifest,
    category: "productivity",
    extensions: ["yomni.ui.workbench"],
  });
  const current = coverArtwork({
    ...manifest,
    id: "other.canvas",
    category: "productivity",
    declarations: {
      consumes: {
        slots: [
          {
            id: "other.canvas.board",
            target: { slot: "yomni.app-conversations.workbenches", version: 1 },
            content: { renderer: "other.canvas.board" },
          },
        ],
      },
    },
  });
  expect(current).toBe("diagram");
  expect(legacy).toBe(current);
});

it("keeps a sparse listing's generated illustration stable when the title changes", () => {
  const output = render({});
  expect(output).toContain("<svg");
  expect(render({ name: "笔记" })).toBe(output);
  expect(render({ icon: "__proto__" })).toBe(output);
});

it("uses a recognizable member for generic bundles and honors explicit bundle artwork", () => {
  const bundle = {
    ...manifest,
    bundle: { members: [{ id: "example.web", version: "1.0.0" }] },
  };
  const members = [undefined, "custom", "globe"];
  expect(coverArtwork(bundle, members)).toBe("globe");
  expect(coverArtwork(bundle, [])).toBe("blocks");
  expect(coverArtwork({ ...bundle, icon: "clock" }, members)).toBe("timer");
  expect(coverArtwork(manifest, members)).toBeUndefined();
});

it("recognizes bundle members by their public services while preserving explicit artwork", () => {
  const provides = {
    "example.provider": { contract: "yomni.agent.runtime", apiVersion: 1 },
  };
  expect(coverArtwork({ ...manifest, provides })).toBe("runtime");
  expect(coverArtwork({ ...manifest, provides, icon: "message" })).toBe(
    "messages",
  );
  expect(coverArtwork({ ...manifest, provides, icon: "timer" })).toBe("timer");
});

it("uses initials for unillustrated members without obscuring publisher artwork", () => {
  const member = (fields: Partial<PluginManifest>) =>
    renderToStaticMarkup(
      createElement(MarketCover, {
        manifest: { ...manifest, name: "Conversation workspaces", ...fields },
        member: true,
      }),
    );
  expect(member({})).toContain(">CW</span>");
  expect(member({ icon: "message" })).not.toContain("catalog-monogram");
  expect(member({ banner: "data:image/png;base64,AQID" })).not.toContain(
    "catalog-monogram",
  );
});
