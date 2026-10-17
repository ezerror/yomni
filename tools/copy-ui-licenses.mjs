import { cp, mkdir } from "node:fs/promises";
await cp("node_modules/@pal/ui/dist/third-party", "dist/third-party", {
  recursive: true,
});
await mkdir("dist/third-party/pierre-diffs", { recursive: true });
await cp(
  "node_modules/@pierre/diffs/LICENSE.md",
  "dist/third-party/pierre-diffs/LICENSE.txt",
);
await mkdir("dist/third-party/pierre-theme", { recursive: true });
await cp(
  "node_modules/@pierre/theme/LICENSE",
  "dist/third-party/pierre-theme/LICENSE.txt",
);
await cp(
  "node_modules/@pierre/theme/NOTICE.md",
  "dist/third-party/pierre-theme/NOTICE.txt",
);
await mkdir("dist/third-party/pierre-theming", { recursive: true });
await cp(
  "node_modules/@pierre/theming/LICENSE.md",
  "dist/third-party/pierre-theming/LICENSE.txt",
);
await mkdir("dist/third-party/shiki", { recursive: true });
await cp("node_modules/shiki/LICENSE", "dist/third-party/shiki/LICENSE.txt");
