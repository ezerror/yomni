import type { ToolContext } from "./plugins";
export interface WebPageInfo {
  instanceId: string;
  title: string;
  url: string;
  active: boolean;
  loading: boolean;
}
export type WebPageCommand =
  | { type: "list" }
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
