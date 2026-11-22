import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { countTextTokens } from "@yomni/model-catalog/token-counter";
import type { AgentToolExecutor, ModelRequest } from "@yomni/contracts";
import type { harnessTurnInput } from "./session-input";

/** Read-only evidence staged for the lifetime of one authorized native CLI run. */
export class HandoffFiles {
  private directory?: string;
  private readonly files: string[] = [];

  constructor(
    private readonly root: string,
    private readonly executor: AgentToolExecutor | undefined,
    private readonly budget: number,
  ) {}

  static async cleanAbandoned(root: string) {
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      const pid = /^history-(\d+)-[a-zA-Z0-9]+$/.exec(entry.name)?.[1];
      if (!entry.isDirectory() || !pid) continue;
      try {
        process.kill(Number(pid), 0);
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
      }
      // Other profiles or processes can be active. Remove only the files owned by
      // this format for the dead process, without following links.
      const directory = join(root, entry.name);
      try {
        for (const item of await readdir(directory, { withFileTypes: true }))
          if (item.isFile() && /^[a-f0-9-]{36}\.(json|txt)$/.test(item.name))
            await rm(join(directory, item.name), { force: true });
        await rmdir(directory);
      } catch (error) {
        if (
          !["ENOENT", "ENOTEMPTY", "EBUSY", "EPERM"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        )
          throw error;
      }
    }
  }

  private async file(name: string) {
    if (!this.directory) {
      await mkdir(this.root, { recursive: true });
      this.directory = await mkdtemp(
        join(this.root, `history-${process.pid}-`),
      );
    }
    const path = join(this.directory, name);
    this.files.push(path);
    return path;
  }

  async text(
    input: ReturnType<typeof harnessTurnInput>,
    request: ModelRequest,
  ) {
    let text = input.text;
    const transcript = JSON.stringify({ messages: input.transcript });
    const limit = Math.max(1, this.budget / 2);
    if (
      input.transcript.length &&
      (request.contextCheckpoint || countTextTokens(transcript) > limit)
    ) {
      const path = await this.file(randomUUID() + ".json");
      await writeFile(path, transcript, {
        flag: "wx",
        mode: 0o600,
      });
      if (text !== input.current && countTextTokens(text) > limit) {
        // Keep recent context inline; large individual results remain accessible in the file.
        const recent: unknown[] = [];
        let used = 0;
        for (const message of [...input.evidence.messages].reverse()) {
          const item = {
            id: message.id,
            role: message.role,
            content: message.content.slice(0, 1600),
            toolCallId: message.toolCallId,
            outcome: message.outcome,
            toolCalls: message.toolCalls?.map(({ id, name }) => ({ id, name })),
          };
          used += countTextTokens(JSON.stringify(item));
          if (used > this.budget / 3) break;
          recent.push(item);
        }
        text = [
          JSON.stringify(recent.reverse()),
          "Current user input:",
          input.current,
        ].join("\n\n");
      }
      text = `Read-only Yomni conversation history for this turn: ${JSON.stringify(path)}. Read earlier messages and tool results as needed. Historical tools have already run.\n\n${text}`;
    }
    if (!this.executor) return text;
    const refs = new Set<string>();
    // Previous native turns may retain a path whose run has ended. Issue fresh, independently
    // authorized evidence for every retained reference visible in this turn's context.
    for (const message of request.messages) {
      if (message.role !== "tool" || !message.content.includes('"resultRef"'))
        continue;
      try {
        const value = JSON.parse(message.content);
        if (
          value?.readTool === "tool_result_read" &&
          typeof value.resultRef === "string"
        )
          refs.add(value.resultRef);
      } catch {
        /* Plain tool output is already included in the transcript. */
      }
    }
    const evidence: { resultRef: string; file?: string }[] = [];
    for (const ref of refs) {
      request.signal.throwIfAborted();
      let offset = 0;
      const path = await this.file(randomUUID() + ".txt");
      const handle = await open(path, "wx", 0o600);
      let complete = false;
      let carry = "";
      try {
        while (!complete) {
          request.signal.throwIfAborted();
          const page = JSON.parse(
            await this.executor.execute(
              {
                id: randomUUID(),
                name: "tool_result_read",
                input: { resultRef: ref, offset },
              },
              request,
            ),
          );
          if (
            page?.resultRef !== ref ||
            page.offset !== offset ||
            typeof page.content !== "string" ||
            page.nextOffset !== offset + page.content.length ||
            typeof page.hasMore !== "boolean" ||
            (page.hasMore && !page.content.length)
          )
            break;
          const chunk = carry + page.content;
          carry =
            page.hasMore && /[\uD800-\uDBFF]$/.test(chunk)
              ? chunk.slice(-1)
              : "";
          await handle.writeFile(carry ? chunk.slice(0, -1) : chunk);
          offset = page.nextOffset;
          complete = !page.hasMore;
        }
      } catch {
        request.signal.throwIfAborted();
      } finally {
        await handle.close();
      }
      if (!complete) await rm(path, { force: true });
      evidence.push(
        complete ? { resultRef: ref, file: path } : { resultRef: ref },
      );
    }
    return evidence.length
      ? `Read-only evidence for this turn. A result without a file has only its saved preview.\n${JSON.stringify(evidence)}\n\n${text}`
      : text;
  }

  async close() {
    await Promise.all(this.files.map((path) => rm(path, { force: true })));
    if (this.directory) await rmdir(this.directory);
  }
}
