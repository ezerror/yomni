import { readFile, writeFile } from "node:fs/promises";
const css = await readFile(
  new URL("../src/scroll-area.css", import.meta.url),
  "utf8",
);
await writeFile(
  new URL("../src/scrollbar-shadow-styles.ts", import.meta.url),
  `// Generated from scroll-area.css; shared by nested ShadowRoot components.\nexport const scrollbarShadowStyles = ${JSON.stringify(css)};\n`,
);
