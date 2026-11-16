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
export interface SshProfile
  extends Omit<SshProfileInput, "secret" | "saveSecret"> {
  id: string;
  hasSavedSecret: boolean;
  status:
    | "disconnected"
    | "connecting"
    | "reconnecting"
    | "connected"
    | "error";
  error?: string;
}
export const SSH_OWNER = "yomni.ssh";
export const SSH_CATALOG = {
  contract: "yomni.ssh.catalog",
  apiVersion: 1,
} as const;
export const SSH_MANAGEMENT = {
  contract: "yomni.ssh.management",
  apiVersion: 1,
} as const;
export const SSH_OPERATIONS = {
  contract: "yomni.ssh.operations",
  apiVersion: 1,
} as const;
export const SSH_READ_PERMISSION = "yomni.ssh.read";
export const SSH_MANAGE_PERMISSION = "yomni.ssh.manage";
export const SSH_CONNECT_PERMISSION = "yomni.ssh.connect";
export interface SshHostKeyChallenge {
  readonly id: string;
  readonly host: string;
  readonly fingerprint: string;
  readonly previous?: string;
}
/** Backend reference ports preserve native file handles and streams within one process. */
export const REMOTE_WORKSPACE_READ = {
  contract: "yomni.workspaces.remote-read",
  apiVersion: 1,
  transport: "reference",
} as const;
export const REMOTE_WORKSPACE_WRITE = {
  contract: "yomni.workspaces.remote-write",
  apiVersion: 1,
  transport: "reference",
} as const;
export const REMOTE_WORKSPACE_PROCESS = {
  contract: "yomni.workspaces.remote-process",
  apiVersion: 1,
  transport: "reference",
} as const;
const normalizeRemotePath = (path: string): string => {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  const normalized = "/" + parts.join("/");
  return normalized !== "/" && path.endsWith("/")
    ? normalized + "/"
    : normalized;
};
/** Opaque profile IDs, never credentials or server host names, identify workspace URIs. */
export function isRemotePath(
  path: unknown,
): path is string & { readonly __sshWorkspace: unique symbol } {
  return typeof path === "string" && path.startsWith("ssh://");
}
export function remotePath(path: string): { profileId: string; path: string } {
  const url = new URL(path);
  if (
    url.protocol !== "ssh:" ||
    !/^[a-zA-Z0-9-]+$/.test(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid remote workspace path");
  const decoded = decodeURIComponent(url.pathname);
  if (/[\0\\]/.test(decoded)) throw new Error("Invalid remote path");
  return { profileId: url.hostname, path: normalizeRemotePath(decoded) };
}
export function workspaceUri(profileId: string, path: string): string {
  if (
    !/^[a-zA-Z0-9-]+$/.test(profileId) ||
    !path.startsWith("/") ||
    /[\0\\]/.test(path)
  )
    throw new Error("Invalid remote workspace");
  return `ssh://${profileId}${normalizeRemotePath(path).split("/").map(encodeURIComponent).join("/")}`;
}
export interface SshConnectionsApi {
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
}
/** Temporary desktop projection while its old renderer moves to ordinary services. */
export interface SshApi extends SshConnectionsApi {
  addProject(id: string, path: string): Promise<void>;
}

/** Backend reference input for process working-directory validation. It does not grant file reading. */
export interface RemoteWorkspaceDirectoryInput {
  readonly root: string;
  readonly input: string;
  readonly lifetime: AbortSignal;
}

/** Public yomni.ssh.connection-editor v1 UI slot. Never passes credentials to consumers. */
export interface SshConnectionEditorProps {
  open: boolean;
  profileId?: string | undefined;
  onClose(): void;
  onSaved(connectionId: string): void;
}
