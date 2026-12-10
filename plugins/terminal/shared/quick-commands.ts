export const quickCommandLabelLimit = 80;
export const quickCommandTextLimit = 4000;

export interface QuickCommand {
  id: string;
  revision: number;
  label: string;
  command: string;
  appendEnter: boolean;
  projectOnly: boolean;
}

export type QuickCommandChange =
  | ({ action: "save" } & QuickCommand)
  | ({ action: "delete" } & Pick<QuickCommand, "id" | "revision">);

export interface QuickCommandList {
  projectScoped: boolean;
  commands: QuickCommand[];
}

export function validQuickCommand(command: Pick<QuickCommand, "label" | "command">) {
  return typeof command.label === "string" && !!command.label.trim() &&
    command.label.trim().length <= quickCommandLabelLimit &&
    typeof command.command === "string" && !!command.command.trim() &&
    command.command.length <= quickCommandTextLimit &&
    // Tabs and line breaks are handled as text. Other terminal control bytes are executable input.
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(command.command);
}

export function quickCommandInput(command: QuickCommand, shell: string): string {
  const separator = /(?:^|[\\/])cmd(?:\.exe)?$/i.test(shell) ? " & " : "; ";
  const lines = command.command.split(/\r\n?|\n/).map((line) =>
    line.replaceAll("\t", " ").trim(),
  ).filter(Boolean);
  return lines.join(separator) + (command.appendEnter ? "\r" : "");
}
