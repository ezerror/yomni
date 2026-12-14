import {
  keyChord,
  readInputPreferences,
} from "@yomni/ui-runtime/preference-storage";
type ShortcutEvent = Pick<
  KeyboardEvent,
  | "key"
  | "ctrlKey"
  | "metaKey"
  | "altKey"
  | "shiftKey"
  | "isComposing"
  | "repeat"
> & {
  code?: string;
  defaultPrevented?: boolean;
  target?: EventTarget | null;
  composedPath?: () => EventTarget[];
};

function isEditing(event: ShortcutEvent): boolean {
  // Events crossing a plugin's ShadowRoot are retargeted to its host element.
  // Inspect the original path so all editors keep their native shortcuts.
  return (event.composedPath?.() ?? (event.target ? [event.target] : [])).some(
    (target) => {
      const element = target as HTMLElement;
      return (
        element.isContentEditable ||
        /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName) ||
        element.getAttribute?.("role") === "textbox"
      );
    },
  );
}

export function windowShortcut(event: ShortcutEvent): string | undefined {
  if (
    event.defaultPrevented ||
    !(event.ctrlKey || event.metaKey) ||
    event.isComposing ||
    event.repeat
  )
    return undefined;
  const prefs = readInputPreferences();
  const chord = keyChord(event);
  if (chord === prefs.newChat) return "yomni.new-conversation";
  if (chord === prefs.settings) return "yomni.open-settings";
  if (chord === prefs.sidebar)
    return isEditing(event) ? undefined : "yomni.toggle-sidebar";
  if (event.altKey || event.shiftKey) return undefined;
  if (event.code === "Backquote") return "yomni.toggle-bottom-panel";
  switch (event.key.toLowerCase()) {
    case "`":
      return "yomni.toggle-bottom-panel";
    case "r":
      return "reload";
    case "y":
      return isEditing(event) ? undefined : "redo";
    default:
      return undefined;
  }
}
