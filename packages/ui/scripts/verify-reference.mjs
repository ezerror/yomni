import { readFile } from "node:fs/promises";
import crypto from "node:crypto";
const root = new URL("../src/reference/", import.meta.url);
const sources = JSON.parse(
  await readFile(new URL("sources.json", root), "utf8"),
);
for (const { project, file, sha256 } of sources) {
  let content = await readFile(new URL(`${project}/${file}`, root), "utf8");
  // Only host inert handling and erased TypeScript assertions differ from source.
  content = content
    .replace(/\r\n/g, "\n")
    .replace(/from "(?:\.\.\/)+icons\.js"/g, 'from "lucide-react"')
    .replace(
      'if (!root || root.closest("[inert]")) return;',
      "if (!root) return;",
    )
    .replace("optionKey(options[idx]!, idx)", "optionKey(options[idx], idx)")
    .replace(
      "const [up, lo] = inside as [Run, Run];",
      "const [up, lo] = inside;",
    );
  if (crypto.createHash("sha256").update(content).digest("hex") !== sha256)
    throw new Error(`Original source changed: ${project}/${file}`);
}
console.log(
  `${sources.length} original component/dependency sources verified (imports relocated; host inert guard; type-only assertions).`,
);
