import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import type { TerminalAgentLaunch } from "@yomni/contracts";
import type { PluginTerminalPort } from "@yomni/plugin-sdk/desktop";

type Shell = Pick<TerminalAgentLaunch, "name" | "executable" | "args" | "env">;
export type QuickCommandShell = Shell & { cwd: string; readyMarker: string };

const bashStartup = `if [[ "$YOMNI_QUICK_COMMAND_LOGIN" == 1 ]]; then
  [[ ! -r /etc/profile ]] || . /etc/profile
  for __yomni_profile in ~/.bash_profile ~/.bash_login ~/.profile; do
    if [[ -r "$__yomni_profile" ]]; then . "$__yomni_profile"; break; fi
  done
elif [[ -r ~/.bashrc ]]; then
  . ~/.bashrc
fi
builtin printf '%s' "$YOMNI_QUICK_COMMAND_READY"
unset YOMNI_QUICK_COMMAND_READY YOMNI_QUICK_COMMAND_LOGIN __yomni_profile
`;

/** Supply readiness from shell initialization, without writing into a startup profile's stdin. */
export async function prepareQuickCommandShell(
  shell: Shell,
  cwd: string,
  storagePath: string,
): Promise<QuickCommandShell> {
  const name = win32.basename(shell.executable).toLowerCase().replace(/\.exe$/, "");
  const token = randomUUID();
  const readyMarker = `\x1b]777;yomni-ready=${token}\x07`;
  const prepared = { ...shell, cwd, readyMarker };
  switch (name) {
    case "pwsh":
    case "powershell": {
      const encoded = shell.args.indexOf("-EncodedCommand");
      const bootstrap = encoded < 0 ? "" : Buffer.from(shell.args[encoded + 1]!, "base64").toString("utf16le");
      // Keep the normal OSC 7 prompt and run the marker after the user's profile.
      const script = `${bootstrap}\n[Console]::Write(('{0}]777;yomni-ready=${token}{1}' -f [char]27, [char]7))\n`;
      return {
        ...prepared,
        args: ["-NoExit", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      };
    }
    case "cmd":
      return { ...prepared, args: ["/K", "echo", readyMarker] };
    case "bash": {
      // Use a stable private file containing only the wrapper. The command stays in the PTY input.
      const directory = join(storagePath, "terminal-startup");
      const file = join(directory, "quick-command-v1.bash");
      await mkdir(directory, { recursive: true });
      const temporary = `${file}.${token}.tmp`;
      try {
        await writeFile(temporary, bashStartup, "utf8");
        await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true });
      }
      return {
        ...prepared,
        args: ["--rcfile", file.replaceAll("\\", "/"), "-i"],
        env: { ...shell.env,
          YOMNI_QUICK_COMMAND_LOGIN: shell.args.some((arg) => arg === "-l" || arg === "--login") ? "1" : "0",
          YOMNI_QUICK_COMMAND_READY: readyMarker,
        },
      };
    }
    case "fish":
      return {
        ...prepared,
        args: [...shell.args, "-i", "-C", `printf '\\033]777;yomni-ready=${token}\\007'`],
      };
    default:
      throw new Error("This shell does not report startup readiness");
  }
}

export async function waitForQuickCommandShell(
  port: PluginTerminalPort,
  marker: string,
  ownerSignal: AbortSignal,
): Promise<void> {
  const signal = AbortSignal.any([ownerSignal, AbortSignal.timeout(10_000)]);
  signal.throwIfAborted();
  const snapshot = port.snapshot();
  if (!snapshot.alive) throw new Error("Terminal closed before startup completed");
  if (snapshot.raw.includes(marker)) return;
  let tail = snapshot.raw.slice(1 - marker.length);
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => {
      stop();
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(signal.reason);
    const stop = port.subscribe(({ data }) => {
      const text = tail + data;
      if (text.includes(marker)) finish();
      else tail = text.slice(1 - marker.length);
    }, () => finish(new Error("Terminal closed before startup completed")));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
