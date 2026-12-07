type ShiftEnterEncoding = "escape-return" | "csi-u";

export function shiftEnterInput(encoding: ShiftEnterEncoding): string {
  return encoding === "csi-u" ? "\x1b[13;2u" : "\x1b\r";
}

interface PasteTerminal {
  modes: { bracketedPasteMode: boolean };
  input(data: string): void;
  paste(text: string): void;
}

const lineBreak = /[\r\n]/;
const pasteMode = /\x1b\[\?(?:\d+;)*2004(?:;\d+)*[hl]/;
const lineEndings = /\r\n?|\n/g;
const printableEscapes = (text: string) => text.replaceAll("\x1b", "␛");

/** Paste follows the current foreground and never submits a known agent draft. */
export function createTerminalPaste(
  terminal: PasteTerminal,
  agentShiftEnter: ShiftEnterEncoding | undefined,
  windowsInputRecords: boolean,
) {
  let interrupted = false;
  let partialMode = "";
  return {
    input(data: string) {
      if (data === "\x03") {
        interrupted = terminal.modes.bracketedPasteMode;
        partialMode = "";
      }
    },
    output(data: string) {
      if (!interrupted) return;
      const pending = partialMode + data;
      // Only mode announcements after the interrupt can re-enable single-line framing.
      if (pasteMode.test(pending)) {
        interrupted = false;
        partialMode = "";
      } else {
        partialMode = pending.slice(-128);
      }
    },
    paste(text: string) {
      const multipleLines = lineBreak.test(text);
      if (agentShiftEnter && windowsInputRecords) {
        return terminal.input(
          printableEscapes(text).replace(
            lineEndings,
            shiftEnterInput(agentShiftEnter),
          ),
        );
      }
      const bracketed = terminal.modes.bracketedPasteMode;
      if (agentShiftEnter && multipleLines && !bracketed) {
        const payload = printableEscapes(text).replace(lineEndings, "\r");
        return terminal.input(`\x1b[200~${payload}\x1b[201~`);
      }
      if (bracketed && interrupted && !multipleLines)
        return terminal.input(printableEscapes(text));
      terminal.paste(bracketed ? printableEscapes(text) : text);
    },
  };
}
