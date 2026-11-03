import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const directory = fileURLToPath(new URL(".", import.meta.url));

/** Each declared HTML entry retains its own lazy modules and packaged assets. */
export default defineConfig({
  root: resolve(directory, "src/frontend"),
  base: "./",
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  plugins: [react()],
  build: {
    outDir: resolve(directory, "dist/ui"),
    emptyOutDir: true,
    rollupOptions: {
      // Slot modules are consumed by their public exports, outside the HTML graph.
      preserveEntrySignatures: "exports-only",
      input: {
        main: resolve(directory, "src/frontend/index.html"),
        menu: resolve(directory, "src/frontend/menu.html"),
      },
      output: {
        entryFileNames: "assets/[name]-[hash].js",
      },
    },
  },
});
