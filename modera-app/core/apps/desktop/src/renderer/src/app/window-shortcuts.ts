type ShortcutEvent = Pick<
  KeyboardEvent,
  | "key"
  | "ctrlKey"
  | "metaKey"
  | "altKey"
  | "shiftKey"
  | "isComposing"
  | "repeat"
>;

export function windowShortcut(event: ShortcutEvent): string | undefined {
  if (
    !(event.ctrlKey || event.metaKey) ||
    event.altKey ||
    event.shiftKey ||
    event.isComposing ||
    event.repeat
  )
    return undefined;
  switch (event.key.toLowerCase()) {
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
