import { isAbsolute, resolve } from "@modera/plugin-sdk/workspace-path";
import type {
  PluginUiDescriptor,
  ToolContext,
  FileProviderSnapshot,
} from "@modera/contracts";
import type { PluginRuntime } from "@modera/plugin-host";
import { DefaultProviderStore } from "./default-provider-store";

export class FileNavigationService {
  constructor(
    private readonly defaults: DefaultProviderStore,
    private readonly list: (
      context: ToolContext,
    ) => readonly PluginUiDescriptor[],
    private readonly openPanel: (
      provider: PluginUiDescriptor,
      path: string,
      context: ToolContext,
    ) => Promise<void>,
    private readonly choose: (
      providers: FileProviderSnapshot["providers"],
      signal: AbortSignal,
    ) => Promise<{ id: string; remember: boolean } | undefined>,
    private readonly changed: () => void,
  ) {}
  private providers(context: ToolContext) {
    return this.list(context).filter(
      (item) =>
        item.slot === "panel" &&
        item.accepts === "file" &&
        (Boolean(context.sessionId) || item.scope === "project"),
    );
  }
  snapshot(context: ToolContext): FileProviderSnapshot {
    return {
      id: "files.open",
      selected: this.defaults.get("files.open"),
      providers: this.providers(context).map((item) => ({
        id: item.id,
        title: item.launcher?.title ?? "File viewer",
      })),
    };
  }
  async select(id: string | undefined, context: ToolContext): Promise<void> {
    if (id && !this.providers(context).some((item) => item.id === id))
      throw new Error("File provider unavailable");
    context.signal.throwIfAborted();
    await this.defaults.set("files.open", id);
    this.changed();
  }
  register(runtime: PluginRuntime): void {
    runtime.commands.register(
      "files",
      [
        {
          id: "files.open",
          title: "Open file",
          visibility: "public",
          readOnly: false,
          requiredPermissions: [],
          inputSchema: {
            type: "object",
            properties: {
              path: { type: "string", minLength: 1, maxLength: 4096 },
            },
            required: ["path"],
            additionalProperties: false,
          },
          run: async (input, execution) =>
            this.open((input as { path: string }).path, execution.context),
        },
      ],
      new AbortController().signal,
      true,
      (context) => this.providers(context).length > 0,
    );
  }
  private async open(
    path: string,
    context: ToolContext,
  ): Promise<{ opened: boolean }> {
    if (
      path.includes("\0") ||
      /^(?:https?|javascript|data):/i.test(path) ||
      path.split(/[\\/]/).includes("..")
    )
      throw new Error("Invalid file path");
    context.signal.throwIfAborted();
    // Resolve once against the originating workspace, before a provider picker can wait.
    if (!isAbsolute(path)) {
      if (!context.workspacePath) throw new Error("File workspace unavailable");
      path = resolve(context.workspacePath, path);
    }
    const snapshot = this.snapshot(context);
    let id = snapshot.selected;
    if (!snapshot.providers.some((item) => item.id === id)) {
      if (!snapshot.selected && snapshot.providers.length === 1)
        id = snapshot.providers[0]!.id;
      else {
        if (!snapshot.providers.length)
          throw new Error("No file viewer enabled");
        const selected = await this.choose(snapshot.providers, context.signal);
        context.signal.throwIfAborted();
        if (!selected) return { opened: false };
        id = selected.id;
        if (selected.remember) await this.select(id, context);
      }
    }
    context.signal.throwIfAborted();
    const provider = this.providers(context).find((item) => item.id === id);
    if (!provider) throw new Error("File provider unavailable");
    await this.openPanel(provider, path, context);
    context.signal.throwIfAborted();
    return { opened: true };
  }
}
