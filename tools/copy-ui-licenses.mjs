import { cp } from "node:fs/promises";
await cp("node_modules/@pal/ui/dist/third-party", "dist/third-party", {
  recursive: true,
});
