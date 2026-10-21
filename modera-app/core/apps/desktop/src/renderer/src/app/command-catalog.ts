import {
  localizeMetadata,
  type PluginCommandDescriptor,
  type PluginUiDescriptor,
} from "@modera/contracts";

export type CommandKind = "action" | "navigation" | "help";
export interface HostCommand {
  id: string;
  title: string;
  category: string;
  keywords: readonly string[];
  kind: CommandKind;
  run: () => Promise<void> | void;
}

/** One host catalog combines app actions, plugin actions and registered destinations. */
export function collectCommands(input: {
  builtins: readonly HostCommand[];
  pluginCommands: readonly PluginCommandDescriptor[];
  workbenches: readonly (PluginUiDescriptor & { scopeProjectId: string })[];
  panels: readonly PluginUiDescriptor[];
  language: string;
  runPlugin: (id: string) => Promise<void>;
  openWorkbench: (id: string) => void;
  openPanel: (id: string, title: string) => void;
}): HostCommand[] {
  const zh = input.language.startsWith("zh");
  const open = (title: string) => (zh ? `打开${title}` : `Open ${title}`);
  const workbenches = input.workbenches
    .filter((item) => item.slot === "pal.ui.workbench" && item.workbench)
    .map((item) => {
      const title = localizeMetadata(item.workbench!, input.language).title;
      return {
        id: `host.workbench.${item.id}`,
        title: open(title),
        category: zh ? "工作台" : "Workbenches",
        keywords: [title, item.id, item.owner],
        kind: "navigation" as const,
        run: () => input.openWorkbench(item.id),
      };
    });
  const panels = input.panels
    .filter((item) => item.slot === "pal.ui.panel" && item.launcher)
    .map((item) => {
      const title = localizeMetadata(item.launcher!, input.language).title;
      return {
        id: `host.panel.${item.id}`,
        title: open(title),
        category: zh ? "面板" : "Panels",
        keywords: [title, item.id, item.owner],
        kind: "navigation" as const,
        run: () => input.openPanel(item.id, title),
      };
    });
  const actions = input.pluginCommands.map((item) => ({
    id: item.id,
    title: item.title,
    category: item.category ?? item.owner,
    keywords: item.keywords,
    kind: item.kind ?? ("action" as const),
    run: () => input.runPlugin(item.id),
  }));
  return [...input.builtins, ...workbenches, ...panels, ...actions];
}
