import { createHash, randomUUID } from "node:crypto";
import type {
  ToolContext,
  RememberedToolApproval,
} from "@modera/contracts";
import type { ToolRegistry } from "@modera/agent-host";
import { readJson, writeJson } from "../infrastructure/atomic-json";

type Grant = RememberedToolApproval & { key: string };
/** Grants bind a scope, owner and exact tool definition; changes require fresh consent. */
export class ApprovalGrants {
  private grants: Grant[] = [];
  private queue = Promise.resolve();
  constructor(
    private path: string,
    private registry: ToolRegistry,
  ) {}
  async initialize() {
    this.grants = await readJson<Grant[]>(this.path, []);
  }
  key(name: string, context: ToolContext): string | undefined {
    const tool = this.registry.get(name);
    if (!tool) return;
    return JSON.stringify([
      context.projectId
        ? ["project", context.projectId]
        : ["session", context.sessionId],
      tool.ownerPluginId,
      createHash("sha256")
        .update(JSON.stringify(tool.contribution.definition))
        .digest("hex"),
    ]);
  }
  has(key: string) {
    return this.grants.some((g) => g.key === key);
  }
  list(): RememberedToolApproval[] {
    return this.grants.map(({ key: _key, ...grant }) => grant);
  }
  remember(
    key: string,
    name: string,
    title: string,
    context: ToolContext,
    active: () => boolean,
  ) {
    return this.update(async () => {
      if (!active() || this.has(key) || this.key(name, context) !== key) return;
      const grant: Grant = {
        id: randomUUID(),
        key,
        name,
        title,
        scope: context.projectId ? "project" : "session",
        scopeId: context.projectId || context.sessionId,
      };
      const next = [...this.grants, grant];
      await this.persist(next);
      // A cancelled/expired request must not leave a lasting approval behind.
      if (!active()) {
        await this.persist(this.grants);
        return;
      }
      this.grants = next;
    });
  }
  revoke(id: string) {
    return this.update(async () => {
      const next = this.grants.filter((g) => g.id !== id);
      await this.persist(next);
      this.grants = next;
    });
  }
  private persist(grants: Grant[]) {
    return writeJson(
      this.path,
      grants.filter((g) => g.scope === "project"),
    );
  }
  private update(action: () => Promise<void>) {
    const result = this.queue.then(action);
    this.queue = result.catch(() => {});
    return result;
  }
}
