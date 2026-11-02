import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const directory = fileURLToPath(new URL(".", import.meta.url));
export default defineConfig({
  root: resolve(directory, "src/frontend"),
  base: "./",
  plugins: [react()],
  resolve: { dedupe: ["react", "react-dom"] },
  build: {
    outDir: resolve(directory, "dist/ui"),
    emptyOutDir: true,
    rollupOptions: {
      input: { overlay: resolve(directory, "src/frontend/overlay.html") },
    },
  },
});
