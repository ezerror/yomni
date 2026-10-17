import { copyFile, rm } from "node:fs/promises";
import "./build-reference-css.mjs";
import "./verify-reference.mjs";
for (const file of ["menu.css", "scroll-area.css", "tasks.css", "tokens.css", "styles.css", "chat.css", "agent-results.css", "tool-presentation.css", "tooltip.css", "notifications.css", "execution.css", "message-scroller.css", "command-menu.css", "agent-forms.css"])
  await copyFile(`src/${file}`, `dist/${file}`);
await copyFile("src/collection.css", "dist/collection.css");
await copyFile("src/settings-codex.css", "dist/settings-codex.css");
// Remove the obsolete generated document from pre-migration builds.
await rm(new URL("../dist/guides.json", import.meta.url), { force: true });
