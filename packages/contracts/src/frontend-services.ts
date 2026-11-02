/** Scope selects data; caller identity and lifetime are always supplied by the platform. */
export interface FrontendServiceOptions {
  readonly scope?:
    | {
        readonly projectId?: string | undefined;
        readonly sessionId?: string | undefined;
      }
    | undefined;
  readonly binding?: import("./plugins").ServiceBinding | undefined;
  readonly timeoutMs?: number | undefined;
}
/** Clone-only wire data. */
export interface FrontendServiceCallRequest extends FrontendServiceOptions {
  readonly alias: string;
  readonly method: string;
  readonly input?: unknown;
}
export interface FrontendServiceOpenRequest extends FrontendServiceCallRequest {
  readonly kind: "call" | "stream" | "subscription";
}
export interface FrontendServiceChannel {
  readonly id: string;
}
export type FrontendServiceChunk =
  | { readonly done: true }
  | { readonly done: false; readonly value: unknown };

/** Every operation remains bound to the originating page/token and its current epoch. */
export interface FrontendServiceTransport {
  call<T = unknown>(
    alias: string,
    method: string,
    input: unknown,
    options?: FrontendServiceOptions,
  ): Promise<T>;
  /** Subscription registration completes before open resolves; streams are not pulled. */
  open(request: FrontendServiceOpenRequest): Promise<FrontendServiceChannel>;
  next(id: string): Promise<FrontendServiceChunk>;
  close(id: string): Promise<void>;
}
