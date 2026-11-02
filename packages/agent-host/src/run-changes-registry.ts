import type {
  RunChangesCapture,
  RunChangesContext,
  RunChangesContribution,
  RunChangesSummary,
} from "@anypal/contracts";
import { cancellable } from "@anypal/plugin-host";

/** Optional presentation providers cannot fail or delay a run indefinitely. */
export class RunChangesRegistry {
  private readonly providers = new Map<
    string,
    { contribution: RunChangesContribution; signal: AbortSignal }
  >();
  constructor(
    private readonly available: (id: string, projectId?: string) => boolean,
    private readonly commands?: (
      owner: string,
      context: RunChangesContext,
    ) => NonNullable<RunChangesContext["command"]>,
    private readonly resourceSignal?: (
      owner: string,
      projectId?: string,
    ) => AbortSignal,
  ) {}
  register(
    owner: string,
    contribution: RunChangesContribution,
    signal: AbortSignal,
  ) {
    const registration = { contribution, signal };
    this.providers.set(owner, registration);
    return () => {
      if (this.providers.get(owner) === registration)
        this.providers.delete(owner);
    };
  }
  async begin(context: RunChangesContext): Promise<{
    finish(): Promise<readonly RunChangesSummary[]>;
    dispose(): void;
  }> {
    const captures: {
      owner: string;
      capture: RunChangesCapture;
      registrationSignal: AbortSignal;
      signal: AbortSignal;
    }[] = [];
    await Promise.all(
      [...this.providers].map(async ([owner, provider]) => {
        if (!this.available(owner, context.projectId)) return;
        const lifetime = AbortSignal.any([
          provider.signal,
          ...(this.resourceSignal
            ? [this.resourceSignal(owner, context.projectId)]
            : []),
        ]);
        const signal = AbortSignal.any([
          context.signal,
          lifetime,
          AbortSignal.timeout(15_000),
        ]);
        try {
          const pending = Promise.resolve(
            provider.contribution.begin({
              ...context,
              signal,
              lifetimeSignal: AbortSignal.any([context.signal, lifetime]),
              ...(this.commands
                ? { command: this.commands(owner, { ...context, signal }) }
                : {}),
            }),
          );
          void pending
            .then(
              (capture) => {
                if (signal.aborted) capture?.dispose?.();
              },
              () => {},
            )
            .catch((error) =>
              console.warn("[Run changes disposal]", owner, error),
            );
          const capture = await cancellable(pending, signal);
          if (capture)
            captures.push({
              owner,
              capture,
              signal: lifetime,
              registrationSignal: provider.signal,
            });
        } catch (error) {
          if (!context.signal.aborted)
            console.warn("[Run changes begin]", owner, error);
        }
      }),
    );
    let finished = false;
    return {
      finish: async () => {
        if (finished) return [];
        finished = true;
        const results = await Promise.all(
          captures.map(
            async ({
              owner,
              capture,
              signal: pluginSignal,
              registrationSignal,
            }) => {
              if (
                pluginSignal.aborted ||
                !this.available(owner, context.projectId)
              )
                return undefined;
              const signal = AbortSignal.any([
                pluginSignal,
                AbortSignal.timeout(20_000),
              ]);
              try {
                const value = await cancellable(
                  capture.finish(
                    signal,
                    this.commands?.(owner, { ...context, signal }),
                  ),
                  signal,
                );
                signal.throwIfAborted();
                if (
                  !this.available(owner, context.projectId) ||
                  this.providers.get(owner)?.signal !== registrationSignal ||
                  !value?.files.length
                )
                  return undefined;
                if (
                  !value.panelId.startsWith(owner + ".") ||
                  value.resource.length > 4000 ||
                  value.files.length > 2000 ||
                  !Number.isSafeInteger(value.added) ||
                  value.added < 0 ||
                  !Number.isSafeInteger(value.removed) ||
                  value.removed < 0
                )
                  throw new Error("Invalid run changes metadata");
                for (const file of value.files) {
                  if (
                    !file.path ||
                    file.path.length > 2000 ||
                    (file.resource?.length ?? 0) > 4000 ||
                    !["added", "modified", "deleted"].includes(file.status) ||
                    !Number.isSafeInteger(file.added) ||
                    file.added < 0 ||
                    !Number.isSafeInteger(file.removed) ||
                    file.removed < 0
                  )
                    throw new Error("Invalid changed file metadata");
                }
                return {
                  ...value,
                  owner,
                  runId: context.runId,
                } satisfies RunChangesSummary;
              } catch (error) {
                console.warn("[Run changes finalization]", owner, error);
                return undefined;
              }
            },
          ),
        );
        return results.filter((value): value is RunChangesSummary => !!value);
      },
      dispose: () => {
        for (const { owner, capture } of captures) {
          try {
            capture.dispose?.();
          } catch (error) {
            console.warn("[Run changes disposal]", owner, error);
          }
        }
      },
    };
  }
}
