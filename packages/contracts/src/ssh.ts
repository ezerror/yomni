export interface SshProfileInput {
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: "password" | "privateKey" | "agent";
  privateKeyPath?: string | undefined;
  secret?: string | undefined;
  saveSecret?: boolean | undefined;
  /** OpenSSH config alias or user@host:port. */
  jumpHost?: string | undefined;
  /** Saved connection whose credentials authenticate the single jump host. */
  jumpProfileId?: string | undefined;
  /** Explicit opt-in only; never forwards private key files. */
  forwardAgent?: boolean | undefined;
}
export interface SshProfile extends Omit<
  SshProfileInput,
  "secret" | "saveSecret"
> {
  id: string;
  hasSavedSecret: boolean;
  status:
    "disconnected" | "connecting" | "reconnecting" | "connected" | "error";
  error?: string;
}
export interface SshApi {
  list(): Promise<readonly SshProfile[]>;
  save(input: SshProfileInput, id?: string): Promise<SshProfile>;
  connect(id: string, secret?: string): Promise<void>;
  disconnect(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  importConfig(alias: string): Promise<SshProfileInput>;
  browse(
    id: string,
    path?: string,
  ): Promise<{ path: string; directories: string[] }>;
  addProject(id: string, path: string): Promise<void>;
}
