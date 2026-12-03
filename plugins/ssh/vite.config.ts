import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const directory = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: resolve(directory, "ui"),
  base: "./",
  plugins: [react()],
  resolve: { dedupe: ["react", "react-dom"] },
  build: {
    outDir: resolve(directory, "dist/ui"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        "host-key": resolve(directory, "ui/host-key.tsx"),
        settings: resolve(directory, "ui/settings.tsx"),
      },
      preserveEntrySignatures: "exports-only",
      external: [
        "react",
        "react-dom",
        "react/jsx-runtime",
        "@yomni/ui-runtime",
      ],
      output: { entryFileNames: "[name].js" },
    },
  },
});
