import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

interface Selection {
  value: string;
  activeRun?: { id: string; value: string };
}

/** A conversation chooses its own retrieval scope; no session ID is shown in UI. */
export class SelectionStore {
  private writes: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string) {}
  private path(project: string, session: string) {
    return join(
      this.root,
      "selections",
      `${createHash("sha256")
        .update(JSON.stringify([project, session]))
        .digest("hex")}.json`,
    );
  }
  private async read(project: string, session: string): Promise<Selection> {
    try {
      const value: unknown = JSON.parse(
        await readFile(this.path(project, session), "utf8"),
      );
      if (typeof value === "string") return { value };
      if (
        value &&
        typeof value === "object" &&
        "value" in value &&
        typeof value.value === "string"
      )
        return value as Selection;
      throw new Error("Could not read the conversation's knowledge selection");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { value: "none" };
      throw error;
    }
  }
  async get(project: string, session: string, runId?: string) {
    if (!session) return "all";
    const selection = await this.read(project, session);
    return selection.activeRun && selection.activeRun.id === runId
      ? selection.activeRun.value
      : selection.value;
  }
  async set(
    project: string,
    session: string,
    value: string,
    activeRunId: () => Promise<string | undefined>,
  ) {
    if (!session) throw new Error("请先打开对话");
    const operation = this.writes
      .catch(() => {})
      .then(async () => {
        const dir = join(this.root, "selections"),
          path = this.path(project, session),
          tmp = `${path}.${randomUUID()}.tmp`;
        await mkdir(dir, { recursive: true });
        const previous = await this.read(project, session);
        if (previous.value === value) return;
        const id = await activeRunId();
        const selection: Selection = { value };
        if (id) {
          selection.activeRun =
            previous.activeRun?.id === id
              ? previous.activeRun
              : { id, value: previous.value };
        }
        try {
          await writeFile(tmp, JSON.stringify(selection), "utf8");
          await rename(tmp, path);
        } catch (error) {
          await unlink(tmp).catch(() => {});
          throw error;
        }
      });
    this.writes = operation;
    await operation;
  }
}
