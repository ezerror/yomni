// A local TUI with observable input and exit. It makes no model requests.
const { appendFileSync } = require("node:fs");

const log = process.argv[2];
if (process.argv.includes("--version")) {
  console.log("terminal parity fixture");
  process.exit(0);
}
const traceInput = process.argv[3] === "--trace-input";
if (process.argv[3] && !traceInput)
  appendFileSync(
    log,
    JSON.stringify({ shell: process.argv[3], cwd: process.cwd() }) + "\n",
  );

const shiftedEnter = ["\x1b[13;2u", "\x1b[13;2~", "\x1b\r"];
let draft = "";
let pending = "";

function render() {
  const lines = draft
    .split("\n")
    .map((line, index) => (index ? "| " : "> ") + line);
  process.stdout.write(
    "\x1b[H\x1b[2JPARITY_AGENT_READY\r\n" + lines.join("\r\n"),
  );
}

function finish() {
  appendFileSync(log, "exit\n");
  process.stdin.setRawMode(false);
  process.stdout.write("\r\nPARITY_AGENT_EXITED\r\n", () => process.exit(0));
}

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  if (traceInput) appendFileSync(`${log}.raw`, chunk);
  pending += chunk;
  while (pending) {
    const newline = shiftedEnter.find((sequence) =>
      pending.startsWith(sequence),
    );
    if (newline) {
      draft += "\n";
      pending = pending.slice(newline.length);
    } else if (shiftedEnter.some((sequence) => sequence.startsWith(pending))) {
      break;
    } else {
      const input = pending[0];
      pending = pending.slice(1);
      if (
        input === "\x03" ||
        ((input === "\r" || input === "\n") && draft === "exit")
      ) {
        finish();
        return;
      }
      if (input === "\r" || input === "\n") {
        appendFileSync(log, JSON.stringify(draft) + "\n");
        draft = "";
      } else if (input >= " ") {
        draft += input;
      }
    }
  }
  render();
});
process.stdin.resume();
render();
