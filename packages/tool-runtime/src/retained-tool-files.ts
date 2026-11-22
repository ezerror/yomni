import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { RegisteredTool } from "./tool-registry";

export interface ToolResultDirectory {
  path: string;
  write?(operation: () => Promise<void>): Promise<void>;
  /** The provider identifies the revision whose access policy produced this result. */
  revision(tool: RegisteredTool): string | undefined;
}

export interface StoredToolResult {
  sessionId: string;
  projectId?: string;
  name: string;
  input: unknown;
  owner: string;
  revision: string;
  text: string;
}

/** One directory per calling authority and conversation scope; only published UUIDs can be read. */
export class RetainedToolFiles {
  private readonly references = new Set<string>();
  constructor(readonly options: ToolResultDirectory) {}

  async initialize() {
    try {
      for (const name of await readdir(this.options.path)) {
        const ref = /^([0-9a-f-]{36})\.json$/i.exec(name)?.[1];
        if (ref) this.references.add(ref);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  get available() {
    return this.references.size > 0;
  }

  async save(ref: string, item: StoredToolResult) {
    if (this.options.write)
      return this.options.write(() => this.persist(ref, item));
    return this.persist(ref, item);
  }

  private async persist(ref: string, item: StoredToolResult) {
    await mkdir(this.options.path, { recursive: true });
    const target = join(this.options.path, ref + ".json");
    try {
      await writeFile(target + ".tmp", JSON.stringify(item), {
        flag: "wx",
        mode: 0o600,
      });
      await rename(target + ".tmp", target);
    } finally {
      await rm(target + ".tmp", { force: true });
    }
    this.references.add(ref);
  }

  async load(ref: string): Promise<StoredToolResult | undefined> {
    if (!this.references.has(ref)) return;
    return JSON.parse(
      await readFile(join(this.options.path, ref + ".json"), "utf8"),
    );
  }
}
