import { randomUUID } from "node:crypto";
import { ipcMain, type WebContents } from "electron";
import type { BrowserAnnotationDraft } from "@modera/contracts";

/** Acknowledge the actual draft write before consuming a captured annotation. */
export class AnnotationDrafts {
  private pending = new Map<
    string,
    { sender: WebContents; finish(accepted: boolean): void }
  >();
  constructor() {
    ipcMain.handle(
      "composer:browser-annotation-result",
      (event, id: unknown, accepted: unknown) => {
        if (
          event.senderFrame !== event.sender.mainFrame ||
          typeof id !== "string"
        )
          return;
        const item = this.pending.get(id);
        if (item?.sender === event.sender) item.finish(accepted === true);
      },
    );
  }
  stage(
    sender: WebContents,
    value: Omit<BrowserAnnotationDraft, "requestId">,
  ): Promise<void> {
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = (accepted: boolean) => {
        clearTimeout(timer);
        sender.removeListener("destroyed", closed);
        this.pending.delete(requestId);
        if (accepted) resolve();
        else reject(new Error("Browser annotation draft unavailable"));
      };
      const closed = () => finish(false);
      const timer = setTimeout(closed, 10000);
      this.pending.set(requestId, { sender, finish });
      sender.once("destroyed", closed);
      try {
        sender.send("composer:browser-annotation", { ...value, requestId });
      } catch {
        finish(false);
      }
    });
  }
}
