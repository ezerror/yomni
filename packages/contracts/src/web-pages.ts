import type { ToolContext } from "./plugins";
export interface NativeBrowserExtension {
  id: string;
  name: string;
  version: string;
  manifest: Record<string, unknown>;
}
/** Native session operations; installation state and package ownership stay with the consumer. */
export interface BrowserExtensionNativePort {
  loaded(): Promise<NativeBrowserExtension[]>;
  load(directory: string): Promise<NativeBrowserExtension>;
  unload(id: string): Promise<void>;
}
export interface WebPageInfo {
  instanceId: string;
  title: string;
  url: string;
  active: boolean;
  loading: boolean;
}
export type WebPageCommand =
  | { type: "extensions-loaded"; instanceId?: string }
  | { type: "extensions-load"; directory: string; instanceId?: string }
  | { type: "extensions-unload"; id: string; instanceId?: string }
  | {
      type: "extensions-store-prompt";
      instanceId: string;
      documentId: string;
      prompt?: unknown;
    }
  | {
      type: "extensions-store-event";
      instanceId: string;
      documentId: string;
      name: string;
      value: unknown;
    }
  | { type: "list" }
  | {
      type: "annotation-capture";
      instanceId?: string;
      token: string;
      comment: string;
    }
  | {
      type: "annotation-validate";
      instanceId: string;
      id: string;
      token: string;
      url: string;
    }
  | {
      type: "annotation-edit" | "annotation-remove";
      instanceId: string;
      id: string;
    }
  | {
      type: "cookies";
      instanceId?: string;
      domain?: string;
      showValues?: boolean;
      offset?: number;
      limit?: number;
    }
  | { type: "cookieDelete"; instanceId?: string; name: string; domain: string }
  | { type: "create"; panel: string; resource: string; url?: string }
  | {
      type: "focus" | "close" | "back" | "forward" | "capture" | "console";
      instanceId?: string;
    }
  | { type: "navigate"; instanceId?: string; url: string }
  | { type: "evaluate"; instanceId?: string; expression: string }
  | { type: "input"; instanceId?: string; event: Record<string, unknown> }
  | { type: "insertText"; instanceId?: string; text: string }
  | {
      type: "cdp";
      instanceId?: string;
      method: string;
      params?: Record<string, unknown>;
    };
/** Trusted backend only; scoped by the host to the plugin and actual conversation. */
export interface WebPagesApi {
  execute(command: WebPageCommand, context: ToolContext): Promise<unknown>;
}
