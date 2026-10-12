import { isRemotePath } from "@modera/plugin-sdk/workspace-path";
import {
  lstat,
  readFile,
  realpath,
  stat,
  writeFile,
} from "@modera/plugin-sdk/workspace-fs";
import {
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "@modera/plugin-sdk/workspace-path";
import type { ModelRequest } from "@modera/contracts";
import type { RuntimePorts } from "../adapter";

const MAX_TEXT_BYTES = 2 * 1024 * 1024;

/** ACP client file requests are limited to the selected project, including symlinks. */
export class AcpFiles {
  constructor(
    private readonly workspace: string,
    private readonly ports: RuntimePorts,
    private readonly request: ModelRequest,
  ) {}
  private async checked(path: unknown, existing: boolean) {
    if (typeof path !== "string" || !isAbsolute(path))
      throw new Error("ACP file path must be absolute");
    const normalized = isRemotePath(this.workspace)
      ? resolve(this.workspace, path)
      : path;
    const root = await realpath(this.workspace);
    const target = existing
      ? await realpath(normalized)
      : await (async () => {
          const entry = await lstat(normalized).catch(() => undefined);
          if (entry?.isSymbolicLink())
            throw new Error("ACP write target is a symlink");
          return entry
            ? realpath(normalized)
            : resolve(
                await realpath(dirname(normalized)),
                normalized.split(/[\\/]/).at(-1)!,
              );
        })();
    const inside = relative(root, target);
    if (
      inside === ".." ||
      inside.startsWith("../") ||
      inside.startsWith("..\\") ||
      isAbsolute(inside)
    )
      throw new Error("ACP file is outside the workspace");
    return target;
  }
  async read(params: { path?: unknown; line?: unknown; limit?: unknown }) {
    const path = await this.checked(params.path, true);
    if ((await stat(path)).size > MAX_TEXT_BYTES)
      throw new Error("ACP file exceeds 2 MB");
    let content = await readFile(path, "utf8");
    if (params.line !== undefined || params.limit !== undefined) {
      const line = params.line === undefined ? 1 : Number(params.line);
      const limit = params.limit === undefined ? 100000 : Number(params.limit);
      if (
        !Number.isInteger(line) ||
        line < 1 ||
        !Number.isInteger(limit) ||
        limit < 0
      )
        throw new Error("Invalid ACP line range");
      content = content
        .split("\n")
        .slice(line - 1, line - 1 + limit)
        .join("\n");
    }
    return { content };
  }
  async write(params: { path?: unknown; content?: unknown }) {
    if (
      typeof params.content !== "string" ||
      Buffer.byteLength(params.content) > MAX_TEXT_BYTES
    )
      throw new Error("Invalid ACP file content");
    const path = await this.checked(params.path, false);
    if (
      !(await this.ports.approve(
        { type: "acp-file-write", path },
        this.request,
      ))
    )
      throw new Error("File change declined");
    this.request.signal.throwIfAborted();
    await writeFile(path, params.content, "utf8");
    return {};
  }
}
