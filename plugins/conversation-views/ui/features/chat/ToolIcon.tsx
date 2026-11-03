import {
  Globe2,
  Search,
  FileText,
  FolderOpen,
  FilePenLine,
  Terminal,
  ListChecks,
  MessagesSquare,
  MousePointer2,
  Camera,
  Code2,
  Clock3,
  Keyboard,
  Upload,
  ArrowLeftRight,
  PanelsTopLeft,
  X,
  Blocks,
} from "@anypal/ui/icons";
import type { ToolPresentation } from "@anypal/contracts";
const icons = {
  globe: Globe2,
  search: Search,
  file: FileText,
  folder: FolderOpen,
  edit: FilePenLine,
  terminal: Terminal,
  list: ListChecks,
  message: MessagesSquare,
  mouse: MousePointer2,
  camera: Camera,
  code: Code2,
  clock: Clock3,
  keyboard: Keyboard,
  upload: Upload,
  arrow: ArrowLeftRight,
  tabs: PanelsTopLeft,
  close: X,
};
export function ToolIcon({
  name,
  size = 14,
}: {
  name?: ToolPresentation["icon"] | undefined;
  size?: number;
}) {
  const Icon = name ? (icons[name] ?? Blocks) : Blocks;
  return <Icon size={size} strokeWidth={1.8} aria-hidden="true" />;
}
