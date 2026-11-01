import { mkdir, realpath, stat } from "@anypal/plugin-sdk/workspace-fs";
import {
  basename,
  join,
  isRemotePath,
} from "@anypal/plugin-sdk/workspace-path";

/** Transitional filesystem mechanism used by the SSH adapter, without catalog ownership. */
export interface WorkspaceDirectoryPort {
  ensure(path: string): Promise<string>;
  resolve(path: string): Promise<string>;
  create(parent: string, name: string): Promise<string>;
  basename(path: string): string;
  samePath(left: string, right: string): boolean;
}

/** Host filesystem boundary for project-directory operations. */
export class NodeWorkspaceDirectory implements WorkspaceDirectoryPort {
  async ensure(path: string): Promise<string> {
    await mkdir(path, { recursive: true });
    return realpath(path);
  }

  async resolve(path: string): Promise<string> {
    const resolved = await realpath(path);
    if (!(await stat(resolved)).isDirectory()) throw new Error("请选择文件夹");
    return resolved;
  }

  async create(parent: string, name: string): Promise<string> {
    const path = join(await realpath(parent), name);
    await mkdir(path); // Exclusive: never reuse or overwrite an existing directory.
    return path;
  }

  basename(path: string): string {
    return basename(path);
  }

  samePath(left: string, right: string): boolean {
    return !isRemotePath(left) &&
      !isRemotePath(right) &&
      process.platform === "win32"
      ? left.toLowerCase() === right.toLowerCase()
      : left === right;
  }
}
