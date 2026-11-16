import { resolve, join } from "node:path";

export async function createTestRenderer(data) {
  let renderer;
  if (
    (process.env.YOMNI_TEST_DEV_RENDERER ??
      process.env.YOMNI_TEST_DEV_RENDERER) !== "0"
  ) {
    const { createServer } = await import("vite");
    const { default: react } = await import("@vitejs/plugin-react");
    renderer = await createServer({
      configFile: false,
      cacheDir: join(data, "vite-cache"),
      root: resolve("src/renderer"),
      plugins: [react()],
      resolve: {
        dedupe: ["react", "react-dom"],
        alias: { "@desktop": resolve("src/renderer") },
      },
      server: {
        port: 0,
        fs: { allow: [resolve("../.."), resolve("../../node_modules"), data] },
      },
    });
    await renderer.listen();
  }
  return renderer;
}
