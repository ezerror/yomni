import { copyFile, rm } from "node:fs/promises";
for (const file of ["tokens.css", "styles.css", "chat.css", "agent-results.css", "tooltip.css", "notifications.css", "execution.css", "message-scroller.css", "command-menu.css"])
  await copyFile(`src/${file}`, `dist/${file}`);
// Remove the obsolete generated document from pre-migration builds.
await rm(new URL("../dist/guides.json", import.meta.url), { force: true });
