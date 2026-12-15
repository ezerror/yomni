import { isAbsolute } from "@yomni/plugin-sdk/workspace-path";
import type { AgentEvent, CliToolActivity, ToolImage } from "@yomni/contracts";
import type { RuntimePorts } from "../adapter";
import { ACP_MAX_LINE_BYTES } from "../transport/acp/acp-peer-limits";
import { imageType } from "./image-bytes";
import { viewedImage } from "./tool-events";

type Tool = Extract<AgentEvent, { type: "external-tool" }>;
interface Pending {
  read: boolean;
  path?: string;
  command: boolean;
  images: Map<string, ToolImage["mimeType"]>;
}

/** One prompt owns its pending images. A status-only update completes the
 * same call, so previews must not be emitted or decoded on each notification. */
export class AcpToolImages {
  private readonly pending = new Map<string, Pending>();
  private buffered = 0;

  constructor(private readonly inspect: RuntimePorts["inspectImage"]) {}

  async apply(tool: Tool, update: Record<string, any>, signal: AbortSignal): Promise<Tool> {
    const state: Pending = this.pending.get(tool.id) ?? {
      read: false, command: false, images: new Map(),
    };
    if (update.kind !== undefined) state.read = update.kind === "read";
    const input = update.rawInput;
    const path = input?.file_path ?? input?.filePath ?? input?.path;
    if (typeof path === "string") state.path = path;
    if (input?.command || input?.cmd) state.command = true;
    const activity = this.readActivity(state);
    if (!activity && this.inspect && tool.status !== "failed" && Array.isArray(update.content)) {
      for (const block of update.content) {
        const image = block?.content;
        if (image?.type !== "image" || typeof image.mimeType !== "string") continue;
        const mime = image.mimeType.toLowerCase();
        const data = image.data;
        if ((mime !== "image/png" && mime !== "image/jpeg") || typeof data !== "string" ||
            state.images.has(data) || this.buffered + data.length > ACP_MAX_LINE_BYTES ||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) continue;
        state.images.set(data, mime);
        this.buffered += data.length;
      }
    }
    if (tool.status === "running") {
      this.pending.set(tool.id, state);
      return tool;
    }
    this.pending.delete(tool.id);
    for (const data of state.images.keys()) this.buffered -= data.length;
    if (tool.status !== "completed") return tool;
    if (activity) return { ...tool, cliActivity: activity };
    if (!this.inspect || !state.images.size) return tool;
    const images: ToolImage[] = [];
    for (const [data, mimeType] of state.images) {
      signal.throwIfAborted();
      try {
        const bytes = Buffer.from(data, "base64");
        if (imageType(bytes) === mimeType && await this.inspect(bytes))
          images.push({ data, mimeType });
      } catch {
        // A missing decoder or a bad preview must not replay a completed tool.
      }
      signal.throwIfAborted();
    }
    return images.length ? { ...tool, images } : tool;
  }

  private readActivity(state: Pending): CliToolActivity | undefined {
    if (!state.read || state.command || !state.path ||
        !isAbsolute(state.path) || /\.svg$/i.test(state.path)) return;
    return viewedImage(state.path);
  }
}
