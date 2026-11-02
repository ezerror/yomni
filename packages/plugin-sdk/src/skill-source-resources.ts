import { open, realpath, readdir, lstat } from "./workspace-fs";
import { isAbsolute, join, relative, resolve } from "./workspace-path";
import type { ServiceCallContext } from "@anypal/contracts/plugin";
import type {
  SkillResourceTree,
  SkillResourcePage,
  SkillExecutionContext,
} from "@anypal/contracts/skills";

/** File access stays with the source owner; consumers receive only relative paths and text pages. */
export function createDirectorySkillResources(
  root:
    | string
    | ((
        scope?: ServiceCallContext,
        execution?: SkillExecutionContext,
      ) => string | Promise<string>),
) {
  const directory = (
    scope?: ServiceCallContext,
    execution?: SkillExecutionContext,
  ) => (typeof root === "string" ? root : root(scope, execution));
  return {
    resources: async (
      scope?: ServiceCallContext,
      execution?: SkillExecutionContext,
    ): Promise<SkillResourceTree> =>
      directoryTree(await directory(scope, execution)),
    resource: async (
      path: string,
      offset: number,
      scope?: ServiceCallContext,
      execution?: SkillExecutionContext,
    ): Promise<SkillResourcePage> =>
      directoryPage(await directory(scope, execution), path, offset),
  };
}
async function directoryTree(root: string): Promise<SkillResourceTree> {
  const entries: { path: string; kind: "file" | "directory" }[] = [];
  async function visit(prefix: string) {
    const children = (
      await readdir(join(root, prefix), { withFileTypes: true })
    ).sort(
      (a, b) =>
        Number(b.isDirectory()) - Number(a.isDirectory()) ||
        a.name.localeCompare(b.name),
    );
    for (const item of children) {
      if (item.isSymbolicLink() || item.name.startsWith(".")) continue;
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      entries.push({ path, kind: item.isDirectory() ? "directory" : "file" });
      if (item.isDirectory()) await visit(path);
    }
  }
  await visit("");
  return { entries };
}
async function directoryPage(
  rootPath: string,
  path: string,
  offset: number,
): Promise<SkillResourcePage> {
  if (
    !path ||
    isAbsolute(path) ||
    /[\\:\x00-\x1f]/.test(path) ||
    path.split("/").some((p) => !p || p === "." || p === "..")
  )
    throw new Error(
      "Choose a relative resource path inside the selected skill",
    );
  const target = await realpath(resolve(rootPath, path)),
    root = await realpath(rootPath),
    rel = relative(root, target);
  if (
    !rel ||
    rel.startsWith("..") ||
    isAbsolute(rel) ||
    !(await lstat(target)).isFile()
  )
    throw new Error("Skill resource escapes its root or is not a file");
  const file = await open(target, "r");
  try {
    const size = (await file.stat()).size,
      bytes = Buffer.alloc(16000);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
    let end = bytesRead;
    if (offset + bytesRead < size && bytesRead) {
      let start = bytesRead - 1;
      while (start > 0 && (bytes[start]! & 0xc0) === 0x80) start--;
      const leading = bytes[start]!;
      const width =
        leading < 0x80
          ? 1
          : (leading & 0xe0) === 0xc0
            ? 2
            : (leading & 0xf0) === 0xe0
              ? 3
              : (leading & 0xf8) === 0xf0
                ? 4
                : 1;
      if (width > bytesRead - start) end = start;
    }
    return {
      path,
      content: bytes.subarray(0, end).toString("utf8"),
      nextOffset: offset + end < size ? offset + end : null,
    };
  } finally {
    await file.close();
  }
}
