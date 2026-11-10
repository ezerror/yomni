import {
  Bot,
  Box,
  Code2,
  File,
  FileDiff,
  Folder,
  Globe,
  Terminal,
} from "@anypal/ui/icons";

/** Shared public launcher icon names, independent of plugin identity. */
const icons = {
  box: Box,
  bot: Bot,
  code: Code2,
  file: File,
  folder: Folder,
  globe: Globe,
  terminal: Terminal,
  "git-diff": FileDiff,
};
export function panelIcon(name?: string) {
  return icons[name as keyof typeof icons] ?? Box;
}
