import { scanPluginDirectories } from "../../src/main/plugins/plugin-directory";
import { productPluginRoot } from "../../src/main/plugins/product-plugin-root";

async function probe() {
  const [plugins, external] = process.argv.slice(2);
  if (!plugins || !external) throw new Error("Expected both plugin roots");
  const shipped = await productPluginRoot(plugins, "0.1.0");
  const scan = await scanPluginDirectories([external], {
    shipped,
    discovery: "metadata",
  });
  const asset = await scan.sources[0]?.readFrontend?.("panel", "index.html");
  console.log(
    JSON.stringify({
      shipped: [...shipped],
      errors: scan.errors,
      sources: scan.sources.map((source) => [
        source.manifest.id,
        source.resourcePath,
      ]),
      frontend: asset && {
        mime: asset.mime,
        html: Buffer.from(asset.body).toString("utf8"),
      },
    }),
  );
}

probe().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
