import { nativePiHome, writePiChatExtensions } from "./chat-extensions";
import { piUnavailable } from "./executable";

export class PiPackageStore {
  private readonly sessions = new Set<string>();

  constructor(
    readonly home: string,
    private readonly executable: (signal: AbortSignal) => Promise<string | undefined>,
    private readonly cliHome = nativePiHome,
  ) {}

  async available(signal: AbortSignal) {
    return Boolean(await this.executable(signal));
  }

  async entry(signal: AbortSignal) {
    const executable = await this.executable(signal);
    if (!executable) throw new Error(piUnavailable);
    return executable;
  }

  async configureChat(home: string, executable: string, signal: AbortSignal) {
    await writePiChatExtensions(home, this.cliHome(), this.home, executable, signal);
  }

  async acquire(session: string): Promise<() => void> {
    if (this.sessions.has(session))
      throw new Error("Wait for this Pi conversation to finish before starting another run.");
    this.sessions.add(session);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.sessions.delete(session);
    };
  }
}
