import { readFile, readdir, writeFile } from "node:fs/promises";

const directory = new URL("../assets/assistant-avatars/", import.meta.url);
const files = (await readdir(directory))
  .filter((name) => name.endsWith(".png"))
  .sort();
const art = Object.fromEntries(
  await Promise.all(
    files.map(async (file) => [
      file.slice(0, -4),
      `data:image/png;base64,${(await readFile(new URL(file, directory))).toString("base64")}`,
    ]),
  ),
);
await writeFile(
  new URL("../dist/assistant-avatar-art.js", import.meta.url),
  `// Generated from assets/assistant-avatars. Self-contained for plugin UI modules.\nexport const assistantAvatarArt = ${JSON.stringify(art)};\n`,
);
