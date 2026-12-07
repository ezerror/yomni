const { writeFileSync } = require("node:fs");

const columns = process.stdout.columns;
if (!columns || columns < 12) throw new Error("PTY width is unavailable");

const url = "https://example.invalid/" + "p".repeat(columns);
const rows = url.match(new RegExp(`.{1,${columns - 4}}`, "g"));
writeFileSync("terminal-link-evidence.json", JSON.stringify({ url, rows }));
process.stdout.write(
  "\x1b[H\x1b[2J" + rows.map((row) => `  ${row}  `).join("\r\n") + "\r\n",
);
