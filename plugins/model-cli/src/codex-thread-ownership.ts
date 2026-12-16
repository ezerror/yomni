import { terminalHandoffError } from "@yomni/contracts";
import { NativeThreadOwners } from "./cli-ownership";

export const codexBusy = () =>
  terminalHandoffError("TERMINAL_BUSY", "Finish the active Codex turn or return from Terminal first.");

export class CodexThreadOwners extends NativeThreadOwners {
  constructor(storage?: string) {
    super(storage, "codex", codexBusy);
  }
}

export type CodexThreadLease = ReturnType<CodexThreadOwners["open"]>;
