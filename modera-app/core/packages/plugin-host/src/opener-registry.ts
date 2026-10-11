import type { ProjectOpenerContribution } from "@modera/contracts";

/**
 * Owner-scoped, disposable external editor launchers. Availability is resolved
 * against the queried project, exactly like every other contribution channel:
 * a plugin enabled only for one project must not leak openers into another.
 */
export class OpenerRegistry {
  private readonly entries = new Map<
    string,
    readonly ProjectOpenerContribution[]
  >();
  constructor(
    private readonly available: (owner: string, projectId?: string) => boolean,
  ) {}

  register(
    owner: string,
    contributions: readonly ProjectOpenerContribution[],
  ): () => void {
    if (this.entries.has(owner))
      throw new Error(`Duplicate opener owner: ${owner}`);
    this.entries.set(owner, contributions);
    return () => {
      if (this.entries.get(owner) === contributions) this.entries.delete(owner);
    };
  }

  /** Probe once, then re-check ownership so a disabled plugin can never be listed. */
  private async probe(
    owner: string,
    contribution: ProjectOpenerContribution,
    projectId?: string,
  ): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const installed = await Promise.race([
        contribution.available(),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 1500);
        }),
      ]);
      return installed === true && this.available(owner, projectId);
    } catch {
      // A failing probe means "not installed"; it must not break the project list.
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /** First owner wins on duplicate ids; ids are validated as owner-prefixed at registration. */
  async list(
    projectId?: string,
  ): Promise<readonly { id: string; label: string }[]> {
    const result: { id: string; label: string }[] = [];
    for (const [owner, contributions] of this.entries) {
      if (!this.available(owner, projectId)) continue;
      for (const contribution of contributions) {
        if (result.some((item) => item.id === contribution.id)) continue;
        if (!(await this.probe(owner, contribution, projectId))) continue;
        result.push({ id: contribution.id, label: contribution.label });
      }
    }
    return result;
  }

  /** Resolves at call time so a plugin disabled after listing cannot still be launched. */
  async open(
    id: string,
    directory: string,
    projectId?: string,
  ): Promise<boolean> {
    for (const [owner, contributions] of this.entries) {
      if (!this.available(owner, projectId)) continue;
      const contribution = contributions.find((item) => item.id === id);
      if (!contribution) continue;
      if (!(await this.probe(owner, contribution, projectId))) return false;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          contribution.open(directory, controller.signal),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort(new Error("Opener timeout"));
              reject(new Error("Opener timeout"));
            }, 10_000);
            controller.signal.addEventListener(
              "abort",
              () => reject(new Error("Opener timeout")),
              { once: true },
            );
          }),
        ]);
        return true;
      } finally {
        clearTimeout(timer);
      }
    }
    return false;
  }
}
