import type {
  RunChangesCapture,
  RunChangesContext,
  RunChangesContribution,
  RunChangesSummary,
} from "@modera/contracts";
import { cancellable } from "@modera/plugin-host";

/** Optional presentation providers cannot fail or delay a run indefinitely. */
export class RunChangesRegistry {
  private readonly providers = new Map<
    string,
    { contribution: RunChangesContribution; signal: AbortSignal }
  >();
  constructor(
    private readonly available: (id: string, projectId?: string) => boolean,
  ) {}
  register(
    owner: string,
    contribution: RunChangesContribution,
    signal: AbortSignal,
  ) {
    this.providers.set(owner, { contribution, signal });
    return () => {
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
      signal: AbortSignal;
    }[] = [];
    await Promise.all(
      [...this.providers].map(async ([owner, provider]) => {
        if (!this.available(owner, context.projectId)) return;
        const signal = AbortSignal.any([
          context.signal,
          provider.signal,
          AbortSignal.timeout(15_000),
        ]);
        try {
          const pending = Promise.resolve(
            provider.contribution.begin({ ...context, signal }),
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
            captures.push({ owner, capture, signal: provider.signal });
        } catch (error) {
          if (!context.signal.aborted)
            console.warn("[Run changes baseline]", owner, error);
        }
      }),
    );
    let finished = false;
    return {
      finish: async () => {
        if (finished) return [];
        finished = true;
        const results = await Promise.all(
          captures.map(async ({ owner, capture, signal: pluginSignal }) => {
            if (!this.available(owner, context.projectId)) return undefined;
            const signal = AbortSignal.any([
              pluginSignal,
              AbortSignal.timeout(20_000),
            ]);
            try {
              const value = await cancellable(capture.finish(signal), signal);
              if (!value?.files.length) return undefined;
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
          }),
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
