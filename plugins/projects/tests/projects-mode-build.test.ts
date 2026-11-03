import { expect, it } from "vitest";
import { build } from "vite";
import { fileURLToPath } from "node:url";

it("retains the Projects slot component in the actual frontend build", async () => {
  const result = await build({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    logLevel: "silent",
    build: { write: false },
  });
  const bundles = Array.isArray(result) ? result : [result];
  const entry = bundles
    .flatMap((bundle) => ("output" in bundle ? bundle.output : []))
    .find((item) => item.fileName === "projects-mode.js");
  expect(entry?.type).toBe("chunk");
  if (entry?.type !== "chunk") throw new Error("Projects entry is missing");
  // Match the source-only module transport used by the slot renderer.
  const module = await import(
    /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`
  );
  const layout = { workspace: "existing layout" };
  expect(module.default({ defaultLayout: layout })).toBe(layout);
}, 60000);
