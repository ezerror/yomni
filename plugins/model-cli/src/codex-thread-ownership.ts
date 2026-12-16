import { terminalHandoffError } from "@yomni/contracts";
import { NativeThreadOwners } from "./cli-ownership";

export const codexBusy = () =>
  terminalHandoffError("TERMINAL_BUSY", "Finish the active Codex turn or return from Terminal first.");

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export class CodexThreadOwners extends NativeThreadOwners {
  constructor(storage?: string) {
    super(storage, "codex", codexBusy, id => uuid.test(id) ? id.toLowerCase() : id);
  }
}

export type CodexThreadLease = ReturnType<CodexThreadOwners["open"]>;
