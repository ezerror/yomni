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
  if (event.code === "Backquote") return "pal.toggle-bottom-panel";
  switch (event.key.toLowerCase()) {
    case "`":
      return "pal.toggle-bottom-panel";
    case "n":
      return "pal.new-conversation";
    case ",":
      return "pal.open-settings";
    case "b":
      return "pal.toggle-sidebar";
    case "r":
      return "reload";
    case "y":
      return "redo";
    default:
      return undefined;
  }
}
