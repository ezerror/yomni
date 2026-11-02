/** Only these plugin-owned messages may be returned to the remote store page. */
export class BrowserExtensionInstallError extends Error {
  constructor(
    readonly stage: "download" | "unpack" | "load" | "save",
    message: string,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "BrowserExtensionInstallError";
  }
}
