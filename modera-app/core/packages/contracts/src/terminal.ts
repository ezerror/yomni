export interface TerminalCreateOptions {
  cols: number;
  rows: number;
}
export interface TerminalSessionInfo {
  id: string;
  shell: string;
  cwd: string;
}
export interface TerminalOutputEvent {
  id: string;
  data: string;
}
export interface TerminalExitEvent {
  id: string;
  exitCode: number;
  signal?: number;
}
export interface TerminalApi {
  create(options: TerminalCreateOptions): Promise<TerminalSessionInfo>;
  write(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  close(id: string): Promise<void>;
  onOutput(listener: (event: TerminalOutputEvent) => void): () => void;
  onExit(listener: (event: TerminalExitEvent) => void): () => void;
}
