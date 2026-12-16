import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { writeAtomicText } from "../atomic-file";
import type { PiChatBinding } from "./session-file";

async function readMarker(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export class InvalidPiReceipt extends Error {
  constructor() {
    super(
      "The Pi delivery record is incomplete. Inspect the session before retrying.",
    );
  }
}

type Outcome = "completed" | "rejected";
function decode(text: string): { inputKey: string; receiptId?: string; outcome?: Outcome } {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new InvalidPiReceipt();
  }
  if (
    typeof value?.inputKey !== "string" ||
    !value.inputKey ||
    (value.receiptId !== undefined && (typeof value.receiptId !== "string" || !value.receiptId)) ||
    (value.outcome !== undefined && (!value.receiptId ||
      (value.outcome !== "completed" && value.outcome !== "rejected")))
  )
    throw new InvalidPiReceipt();
  return value;
}

/** Read while holding the conversation lease. Legacy markers have no receipt ID. */
export async function piTurnReceipt(
  directory: string,
  binding?: PiChatBinding,
) {
  const path = join(directory, "yomni-pending.json");
  const previous = await readMarker(path);
  const pending = previous === undefined ? undefined : decode(previous);
  const committed =
    binding?.receiptId &&
    pending?.receiptId === binding.receiptId &&
    pending.inputKey === binding.inputKey;
  return {
    uncertainInput: committed || pending?.outcome ? undefined : pending?.inputKey,
    settled: pending?.outcome ? { inputKey: pending.inputKey, outcome: pending.outcome } : undefined,
    async begin(inputKey: string) {
      const receiptId = randomUUID();
      const text = JSON.stringify({ inputKey, receiptId });
      if ((await readMarker(path)) !== previous)
        throw new Error(
          "The Pi delivery record changed. Reopen the conversation before retrying.",
        );
      await writeAtomicText(path, text, 0o600);
      return {
        receiptId,
        // A handled command can legitimately have no session file. Keep its
        // result with the original dispatch instead of fabricating a binding.
        async settle(outcome: Outcome) {
          if ((await readMarker(path)) !== text) throw new InvalidPiReceipt();
          await writeAtomicText(path, JSON.stringify({ inputKey, receiptId, outcome }), 0o600);
        },
        // Never discard another attempt's marker. Only restore the old bytes
        // when we know the first RPC prompt was never invoked.
        async finish(unsent = false) {
          if ((await readMarker(path)) !== text) return;
          if (unsent && previous !== undefined)
            await writeAtomicText(path, previous, 0o600);
          else await rm(path, { force: true });
        },
      };
    },
  };
}
