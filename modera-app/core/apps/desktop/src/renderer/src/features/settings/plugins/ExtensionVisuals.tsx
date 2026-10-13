import {
  FileText,
  Folder,
  ListChecks,
  Plug,
  Puzzle,
  Search,
  Globe,
  Compass,
  Terminal,
  MessageCircle,
  Sparkles,
  Camera,
  Mic,
  Database,
  Brain,
  Bell,
  GitBranch,
  Code2,
  Clock,
  Box,
  BarChart3,
  Play,
} from "@modera/ui/icons";

export function ExtensionIcon({
  kind,
  category,
  large = false,
  icon,
  bare = false,
}: {
  kind: "plugin" | "skill" | "mcp";
  category?: string;
  large?: boolean;
  icon?: string | undefined;
  bare?: boolean;
}): React.JSX.Element {
  const custom = (
    {
      globe: Globe,
      compass: Compass,
      terminal: Terminal,
      search: Search,
      tasks: ListChecks,
      folder: Folder,
      message: MessageCircle,
      puzzle: Puzzle,
      sparkles: Sparkles,
      camera: Camera,
      mic: Mic,
      database: Database,
      brain: Brain,
      bell: Bell,
      "git-branch": GitBranch,
      code: Code2,
      clock: Clock,
      box: Box,
      "chart-no-axes-column-increasing": BarChart3,
      play: Play,
      file: FileText,
    } as Record<string, typeof Globe>
  )[icon ?? ""];
  const Icon =
    custom ??
    (kind === "mcp"
      ? Plug
      : kind === "skill"
        ? FileText
        : category === "files"
          ? Folder
          : category === "search"
            ? Search
            : category === "tasks"
              ? ListChecks
              : Puzzle);
  const glyph = icon?.match(/^data:image\/(png|webp);base64,/) ? (
    <img
      src={icon}
      alt=""
      width={large ? 32 : 22}
      height={large ? 32 : 22}
      style={{ objectFit: "contain" }}
    />
  ) : (
    <Icon size={large ? 32 : 22} strokeWidth={1.7} />
  );
  if (bare) return <>{glyph}</>;
  return (
    <span
      className={`extension-icon ${kind} ${large ? "large" : ""} ${icon?.startsWith("data:image/") ? "custom-image" : ""}`}
    >
      {glyph}
    </span>
  );
}
export function ExtensionToggle({
  enabled,
  disabled,
  label,
  onChange,
}: {
  enabled: boolean;
  disabled: boolean;
  label: string;
  onChange(): void;
}): React.JSX.Element {
  return (
    <button
      className="extension-toggle"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
    >
      <span />
    </button>
  );
}
