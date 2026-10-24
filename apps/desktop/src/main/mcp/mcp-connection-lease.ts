import { Effect, Either, Exit, Scope } from "effect";
import { hostError } from "../infrastructure/host-error";

export interface McpConnectionResource {
  open(): Promise<readonly string[]>;
  close(): Promise<void>;
}

/** Effect owns the acquired transport until the host explicitly closes its lease. */
export class McpConnectionLease {
  private closed = false;

  private constructor(
    readonly names: readonly string[],
    private readonly scope: Scope.CloseableScope,
  ) {}

  static async open(
    connection: McpConnectionResource,
  ): Promise<McpConnectionLease> {
    const scope = await Effect.runPromise(Scope.make());
    try {
      const acquired = await Effect.runPromise(
        Effect.either(
          Effect.acquireRelease(
            Effect.tryPromise({
              try: () => connection.open(),
              catch: (cause) =>
                hostError(cause, "CONNECTION_FAILED", "mcp", true),
            }),
            () => Effect.promise(() => connection.close()),
          ).pipe(Effect.provideService(Scope.Scope, scope)),
        ),
      );
      if (Either.isLeft(acquired)) throw acquired.left;
      return new McpConnectionLease(acquired.right, scope);
    } catch (error) {
      await Effect.runPromise(Scope.close(scope, Exit.fail(error))).catch(
        () => {},
      );
      // Some transports partially open before acquisition fails.
      await connection.close().catch(() => {});
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await Effect.runPromise(Scope.close(this.scope, Exit.succeed(undefined)));
  }
}
