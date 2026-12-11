// Adapted from ORCA 095b7fda52205d11ed7fe34f56f5fb04b26b0511, src/shared/terminal/protocol/escape/terminal-partial-escape-tail.ts.
// Copyright (c) 2026 Lovecast Inc. MIT license. See THIRD_PARTY_NOTICES.
// Snapshots serialize cells, not xterm’s pending parser bytes. Carry the incomplete escape after the screen so the next live chunk completes it instead of printing it (Bug E).

import { classifyTerminalEscapeIntroducer } from "./terminal-escape-introducer";

// Mirror xterm’s VT500 states; C0 controls except ESC/CAN/SUB execute without aborting the sequence.
type ScanState =
  | "ground"
  | "esc"
  | "escIntermediate"
  | "csi"
  | "osc"
  | "oscEsc"
  | "string"
  | "stringEsc";

const ESC = 0x1b;
const CAN = 0x18;
const SUB = 0x1a;
const BEL = 0x07;
const OSC = 0x9d;
const ST = 0x9c;
const ESCAPE_START = /[\x1b\x9d]/;

// Bound unterminated OSC/DCS memory and snapshot size; beyond the cap, carry an inert prefix instead of the sequence.
export const MAX_PARTIAL_ESCAPE_TAIL_LENGTH = 4096;

// Past the cap, a bare state prefix would let the continuation print or dispatch as a new command
// (#44623), so replay one that keeps xterm discarding until the sequence ends.
// A non-numeric OSC id aborts the command until BEL/ST.
const INERT_OSC_PREFIX = "\x1b]x;";
// A private marker after a parameter enters DCS_IGNORE until ST.
const INERT_DCS_PREFIX = "\x1bP0<";
const INERT_PREFIX_BY_STATE_PREFIX: Record<string, string> = {
  "\x1b]": INERT_OSC_PREFIX,
  "\x1bP": INERT_DCS_PREFIX,
  "\x1b[": "\x1b[0<", // the same marker enters CSI_IGNORE until the final byte
};
const INERT_STRING_PREFIXES = new Set([INERT_OSC_PREFIX, INERT_DCS_PREFIX]);
// oxlint-disable-next-line no-control-regex -- the C0 bytes that can end an open OSC/DCS string.
const STRING_END_BYTE = /[\x07\x18\x1a\x1b\x9c\x9d]/;

/** ESC-state transition shared by the fresh-ESC and abort-reprocess paths. */
function stateAfterEscByte(code: number): ScanState {
  switch (classifyTerminalEscapeIntroducer(code)) {
    case "csi":
      return "csi";
    case "osc":
      return "osc";
    case "string":
      return "string";
    case "intermediate":
      return "escIntermediate";
    case "execute":
      return "esc"; // the ESC is still pending; a further ESC arrives via the callers
    case "final":
      return "ground";
  }
}

/** Return the incomplete trailing escape (empty when clean), preserving extract(a + b) === extract(extract(a) + b) for incremental ingest. */
export function extractPartialEscapeTail(stream: string): string {
  return scanPartialEscapeTail(stream, false);
}

const STATE_PREFIX: Record<ScanState, string> = {
  ground: "",
  esc: "\x1b",
  escIntermediate: "\x1b ",
  csi: "\x1b[",
  osc: "\x1b]",
  oscEsc: "\x1b",
  string: "\x1bP",
  stringEsc: "\x1b",
};

/** Boundary-only fold; its constant-size state is NOT a replayable application tail. */
export function advanceTerminalEscapeBoundary(
  statePrefix: string,
  chunk: string,
): string {
  if (!statePrefix && !ESCAPE_START.test(chunk)) {
    return "";
  }
  return scanPartialEscapeTail(statePrefix + chunk, true);
}

function scanPartialEscapeTail(
  stream: string,
  stateOnly: boolean,
  complete?: (sequence: string) => void,
): string {
  let state: ScanState = "ground";
  let start = 0;
  const nextEscape = /[\x1b\x9d]/g;
  for (let i = 0; i < stream.length; i++) {
    if (state === "ground") {
      // Skip text runs while retaining both the ESC and C1 OSC introducers.
      nextEscape.lastIndex = i;
      const escape = nextEscape.exec(stream)?.index ?? -1;
      if (escape === -1) {
        return "";
      }
      start = escape;
      i = escape;
      state = stream.charCodeAt(i) === OSC ? "osc" : "esc";
      continue;
    }
    const code = stream.charCodeAt(i);
    if (code === OSC) {
      start = i;
      state = "osc";
      continue;
    }
    if (
      code === ESC &&
      state !== "osc" &&
      state !== "string" &&
      state !== "oscEsc" &&
      state !== "stringEsc"
    ) {
      // ESC aborts a pending ESC/CSI sequence and starts a new one.
      start = i;
      state = "esc";
      continue;
    }
    // ESC/intermediate states need the same CAN/SUB abort as CSI/OSC/string or they retain bogus tails.
    if (
      (code === CAN || code === SUB) &&
      (state === "esc" || state === "escIntermediate")
    ) {
      state = "ground";
      continue;
    }
    switch (state) {
      case "esc":
        if (code === 0x63) complete?.("\x1bc");
        state = stateAfterEscByte(code);
        break;
      case "escIntermediate":
        if (code >= 0x30 && code <= 0x7e) {
          state = "ground";
        }
        // 0x20–0x2f stays; other C0 executes and stays (CAN/SUB handled above).
        break;
      case "csi":
        if (code === CAN || code === SUB) {
          state = "ground";
        } else if (code >= 0x40 && code <= 0x7e) {
          state = "ground"; // final byte completes the CSI
        }
        // params/intermediates (0x20–0x3f), C0, DEL stay in-sequence.
        break;
      case "osc":
        if (complete && (code === BEL || code === ESC || code === ST) &&
          i - start <= MAX_PARTIAL_ESCAPE_TAIL_LENGTH) {
          const sequence = stream.charCodeAt(start) === OSC
            ? "\x1b]" + stream.slice(start + 1, i)
            : stream.slice(start, i);
          complete(sequence);
        }
        if (code === BEL || code === CAN || code === SUB || code === ST) {
          state = "ground";
        } else if (code === ESC) {
          state = "oscEsc";
        }
        break;
      case "oscEsc":
        if (code === 0x5c) {
          state = "ground"; // ESC \ = ST terminates the OSC
        } else {
          if (code === 0x63) complete?.("\x1bc");
          // The ESC aborted the OSC and opened a new sequence at i-1 — except a
          // second ESC starts its own sequence at i, and CAN/SUB abort to ground.
          start = code === ESC ? i : i - 1;
          state =
            code === ESC
              ? "esc"
              : code === CAN || code === SUB
                ? "ground"
                : stateAfterEscByte(code);
        }
        break;
      case "string":
        if (code === CAN || code === SUB || code === ST) {
          state = "ground";
        } else if (code === ESC) {
          state = "stringEsc";
        }
        break;
      case "stringEsc":
        if (code === 0x5c) {
          state = "ground";
        } else {
          if (code === 0x63) complete?.("\x1bc");
          start = code === ESC ? i : i - 1;
          state =
            code === ESC
              ? "esc"
              : code === CAN || code === SUB
                ? "ground"
                : stateAfterEscByte(code);
        }
        break;
    }
  }
  // ESC already ends a string in xterm; replay only its pending escape state.
  if (state === "oscEsc" || state === "stringEsc") {
    return "\x1b";
  }
  return stateOnly
    ? STATE_PREFIX[state]
    : state === "ground"
      ? ""
      : stream.slice(start);
}

/** Advance the incremental tail, capped by capPartialEscapeTail. */
export function advancePartialEscapeTail(
  pendingTail: string,
  chunk: string,
  complete?: (sequence: string) => void,
): string {
  // No pending state and no introducer avoids concatenation and the full chunk walk.
  if (pendingTail.length === 0 && !ESCAPE_START.test(chunk)) {
    return "";
  }
  // An inert string stays inert until a byte that can end it, so large payloads skip the char walk.
  if (INERT_STRING_PREFIXES.has(pendingTail) && !STRING_END_BYTE.test(chunk)) {
    return pendingTail;
  }
  return capPartialEscapeTail(scanPartialEscapeTail(pendingTail + chunk, false, complete));
}

/** Past the cap, replace a tail with an inert prefix in the same parser state. */
export function capPartialEscapeTail(tail: string): string {
  if (tail.length <= MAX_PARTIAL_ESCAPE_TAIL_LENGTH) {
    return tail;
  }
  const statePrefix = advanceTerminalEscapeBoundary("", tail);
  return INERT_PREFIX_BY_STATE_PREFIX[statePrefix] ?? statePrefix;
}
