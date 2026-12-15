import { readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const icons = {
  anthropic: "anthropic.svg",
  claude: "claude-color.svg",
  baidu: "baidu-color.svg",
  deepseek: "deepseek-color.svg",
  doubao: "doubao-color.svg",
  github: "github.svg",
  figma: "figma-color.svg",
  notion: "notion.svg",
  gemini: "gemini-color.svg",
  huggingface: "huggingface-color.svg",
  minimax: "minimax-color.svg",
  mistral: "mistral-color.svg",
  moonshot: "moonshot.svg",
  nvidia: "nvidia-color.svg",
  ollama: "ollama.svg",
  openai: "openai.svg",
  opencode: "opencode.svg",
  openrouter: "openrouter-color.svg",
  qwen: "qwen-color.svg",
  silicon: "siliconcloud-color.svg",
  vllm: "vllm-color.svg",
  xai: "xai.svg",
  zhipu: "zhipu-color.svg",
};

const assets = Object.fromEntries(
  await Promise.all(
    Object.entries(icons).map(async ([name, filename]) => {
      const bytes = await readFile(
        require.resolve(`@lobehub/icons-static-svg/icons/${filename}`),
      );
      return [name, `data:image/svg+xml;base64,${bytes.toString("base64")}`];
    }),
  ),
);
await writeFile(
  new URL("../src/model-brand-assets.ts", import.meta.url),
  `// Generated from @lobehub/icons-static-svg (MIT License); run npm run build:brand-icons.\nexport const modelBrandAssets = ${JSON.stringify(assets, null, 2)} as const;\n`,
);

const directory = new URL("../assets/connectors/", import.meta.url);
const connectors = {};
for (const file of (await readdir(directory)).sort()) {
  if (!/\.(png|svg)$/.test(file)) continue;
  const bytes = await readFile(new URL(file, directory));
  const mime = file.endsWith(".svg") ? "svg+xml" : "png";
  connectors["builtin:" + file.slice(0, -4)] =
    "data:image/" + mime + ";base64," + bytes.toString("base64");
}
await writeFile(
  new URL("../src/connector-brand-assets.ts", import.meta.url),
  `// Generated from assets/connectors. Run npm run build:brand-icons.\nexport const connectorBrandAssets: Readonly<Record<string, string>> = ${JSON.stringify(connectors, null, 2)};\n`,
);
