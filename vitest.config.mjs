import { fileURLToPath } from "node:url";
const source = (name) =>
  fileURLToPath(
    new URL(
      "../../modera/modera-app/core/packages/" + name + "/src",
      import.meta.url,
    ),
  );
export default {
  resolve: {
    alias: {
      "@pal/plugin-sdk": source("plugin-sdk"),
      "@pal/contracts": source("contracts"),
      "@modera/plugin-sdk": source("plugin-sdk"),
      "@modera/contracts": source("contracts"),
      "@modera/plugin-host": source("plugin-host"),
    },
  },
  test: {
    include: [
      "file-manager",
      "panel-errors",
      "ssh-listing",
      "ssh-saving",
      "ssh-browse-latency",
    ].map((name) =>
      fileURLToPath(
        new URL("./tests/" + name + ".test.ts", import.meta.url),
      ).replaceAll("\\", "/"),
    ),
    fileParallelism: false,
  },
};
