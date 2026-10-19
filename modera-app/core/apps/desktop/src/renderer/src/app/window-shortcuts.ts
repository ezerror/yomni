type ShortcutEvent = Pick<
  KeyboardEvent,
  | "key"
  | "ctrlKey"
  | "metaKey"
  | "altKey"
  | "shiftKey"
  | "isComposing"
  | "repeat"
> & { code?: string };

export function windowShortcut(event: ShortcutEvent): string | undefined {
  if (
    !(event.ctrlKey || event.metaKey) ||
    event.altKey ||
    event.shiftKey ||
    event.isComposing ||
    event.repeat
  )
    return undefined;
  if (event.code === "Backquote") return "modera:toggle-bottom-panel";
  switch (event.key.toLowerCase()) {
    case "`":
      return "modera:toggle-bottom-panel";
    case "n":
      return "modera:new-conversation";
    case ",":
      return "modera:open-settings";
    case "b":
      return "modera:toggle-sidebar";
    case "r":
      return "reload";
    case "y":
      return "redo";
    default:
      return undefined;
  }
}
