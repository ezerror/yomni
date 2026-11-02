import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import type { WebPreviewState } from "@anypal/contracts";
export function isChromeStoreUrl(value: string): boolean {
  try {
    return new URL(value).origin === "https://chromewebstore.google.com";
  } catch {
    return false;
  }
}
export function chromeStoreDetailId(value: string): string | undefined {
  if (!isChromeStoreUrl(value)) return;
  const parts = new URL(value).pathname.split("/").filter(Boolean);
  return parts[0] === "detail"
    ? parts.slice(1).find((part) => /^[a-p]{32}$/.test(part))
    : undefined;
}
/** Native document provenance and IPC only; the declared plugin command owns store operations. */
export class PageChromeStore {
  prompt: NonNullable<WebPreviewState["extensionStorePrompt"]> | undefined;
  documentId = randomUUID();
  private gesture = 0;
  private document = new AbortController();
  constructor(
    private contents: WebContents,
    private host: {
      assert(active?: boolean): void;
      dispatch(input: unknown, signal: AbortSignal): Promise<unknown>;
      changed(): void;
    },
    private instanceId: string,
  ) {
    contents.on("ipc-message", (event, channel) => {
      if (
        channel === "browser:store-gesture" &&
        event.senderFrame === contents.mainFrame &&
        isChromeStoreUrl(contents.getURL())
      )
        this.gesture = Date.now();
    });
    contents.ipc.handle("browser:chrome-store", async (event, request) => {
      try {
        if (
          event.senderFrame !== contents.mainFrame ||
          !isChromeStoreUrl(event.senderFrame.url)
        )
          throw new Error("Store document required");
        return { ok: true, value: await this.call(request) };
      } catch {
        return {
          ok: false,
          error: "Extension operation could not be completed. Try again.",
        };
      }
    });
    contents.on("did-start-navigation", (_event, _url, _inPlace, mainFrame) => {
      if (mainFrame) this.reset();
    });
    contents.on("destroyed", () => this.reset());
  }
  private reset() {
    const old = this.documentId;
    this.document.abort();
    this.document = new AbortController();
    this.documentId = randomUUID();
    this.prompt = undefined;
    this.gesture = 0;
    void this.host
      .dispatch(
        { type: "extension-store-reset", documentId: old },
        this.document.signal,
      )
      .catch(() => {});
  }
  private input(type: string, value: object = {}) {
    this.host.assert(true);
    if (
      this.contents.isDestroyed() ||
      !isChromeStoreUrl(this.contents.getURL())
    )
      throw new Error("Store document required");
    return {
      type,
      instanceId: this.instanceId,
      documentId: this.documentId,
      url: this.contents.getURL(),
      ...value,
    };
  }
  call(request: unknown): Promise<unknown> {
    const gesture = Date.now() - this.gesture <= 5000;
    this.gesture = 0;
    return this.host.dispatch(
      this.input("extension-store-request", { request, gesture }),
      this.document.signal,
    );
  }
  respond(token: string, confirmed: boolean): Promise<unknown> {
    return this.host.dispatch(
      this.input("extension-store-response", { token, confirmed }),
      this.document.signal,
    );
  }
  project(documentId: string, prompt: unknown): void {
    if (documentId !== this.documentId)
      throw new Error("Store document changed");
    this.prompt = prompt as typeof this.prompt;
    this.host.changed();
  }
  emit(name: string, value: unknown) {
    if (
      !this.contents.isDestroyed() &&
      isChromeStoreUrl(this.contents.getURL())
    )
      this.contents.send("browser:store-changed", name, value);
  }
}
