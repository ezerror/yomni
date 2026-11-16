import * as fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { searchProject as search, type SearchInput } from "../src/ripgrep";
import {
  researchProject as research,
  type ResearchInput,
} from "../src/research";
/** Test transport only; actual authorization remains the host's responsibility. */
export function fixtureCommands(context: ToolContext) {
  const resources = new Map<
    string,
    {
      child: ReturnType<typeof spawn>;
      result: Promise<{ output: string; error: string; code: number | null }>;
    }
  >();
  const commands = {
    async execute(id: string, raw: unknown): Promise<any> {
      const input = raw as any;
      context.signal.throwIfAborted();
      if (id === "yomni.search.content" || id === "yomni.search.files")
        return search(input, context, id.endsWith("files"), commands);
      if (id === "yomni.search.research")
        return research(input, context, commands);
      if (id === "yomni.fs.read") {
        if (input.operation === "realpath") return fs.realpath(input.path);
        const stat = await fs.lstat(input.path);
        return { symlink: stat.isSymbolicLink() };
      }
      if (id === "yomni.process.start") {
        const child = spawn(input.executable, input.args, {
          cwd: input.cwd,
          windowsHide: true,
          signal: context.signal,
        });
        let output = "",
          error = "";
        child.stdout.setEncoding("utf8").on("data", (value) => {
          output += value;
        });
        child.stderr.setEncoding("utf8").on("data", (value) => {
          error += value;
        });
        const result = new Promise<{
          output: string;
          error: string;
          code: number | null;
        }>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve({ output, error, code }));
        });
        void result.catch(() => {});
        const processId = randomUUID();
        resources.set(processId, { child, result });
        return { processId };
      }
      const item = resources.get(input.processId)!;
      if (id === "yomni.process.read") {
        const value = await item.result;
        return {
          nextCursor: value.output.length,
          lostOutput: false,
          hasMore: false,
          status: "exited",
          exit: { code: value.code },
          chunks: [
            { stream: "stdout", data: value.output },
            { stream: "stderr", data: value.error },
          ],
        };
      }
      item?.child.kill();
      if (id === "yomni.process.release") resources.delete(input.processId);
      return {};
    },
  };
  return commands;
}
export const searchProject = (
  input: SearchInput,
  context: ToolContext,
  files = false,
) => search(input, context, files, fixtureCommands(context));
export const researchProject = (input: ResearchInput, context: ToolContext) =>
  research(input, context, fixtureCommands(context));
