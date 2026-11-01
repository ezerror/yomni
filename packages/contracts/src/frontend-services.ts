/** Clone-only wire data. The host supplies plugin identity, scope and revocation. */
export interface FrontendServiceCallRequest {
  readonly alias: string;
  readonly method: string;
  readonly input?: unknown;
  readonly timeoutMs?: number | undefined;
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
    options?: { readonly timeoutMs?: number },
  ): Promise<T>;
  /** Subscription registration completes before open resolves; streams are not pulled. */
  open(request: FrontendServiceOpenRequest): Promise<FrontendServiceChannel>;
  next(id: string): Promise<FrontendServiceChunk>;
  close(id: string): Promise<void>;
}
