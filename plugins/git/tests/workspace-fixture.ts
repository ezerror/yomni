import * as fs from "@yomni/plugin-sdk/workspace-fs";
import { execFile } from "@yomni/plugin-sdk/workspace-process";
import { randomUUID } from "node:crypto";
const processes = new Map<string, Promise<Buffer>>();
export const workspaceFixture = {
  ...fs,
  async execute(id: string, input: any) {
    if (id === "yomni.process.start") {
      const processId = randomUUID();
      const pending = new Promise<Buffer>((resolve, reject) => {
        execFile(
          input.executable,
          input.args,
          {
            cwd: input.cwd,
            encoding: "buffer",
            timeout: input.timeoutMs,
            maxBuffer: 16 * 1024 * 1024,
            windowsHide: true,
          },
          (error, stdout) =>
            error ? reject(error) : resolve(Buffer.from(stdout)),
        );
      });
      void pending.catch(() => {});
      processes.set(processId, pending);
      return { processId };
    }
    if (id === "yomni.process.read") {
      const bytes = await processes.get(input.processId)!;
      return {
        nextCursor: bytes.length,
        lostOutput: false,
        hasMore: false,
        status: "exited",
        exit: { code: 0 },
        chunks: [{ stream: "stdout", data: bytes.toString("base64") + "\n" }],
      };
    }
    if (id === "yomni.process.release") {
      processes.delete(input.processId);
      return {};
    }
    throw new Error(`Unexpected fixture command: ${id}`);
  },
};
