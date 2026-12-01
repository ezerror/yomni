import { StatusBarButton } from "@yomni/ui";
import { Terminal } from "@yomni/ui/icons";

export function TerminalStatusItem({
  locale,
  workspaceAvailable,
  onOpenPanel,
}: {
  locale: string;
  workspaceAvailable: boolean;
  onOpenPanel: (id: string, title: string, region: "bottom") => void;
}) {
  const zh = locale.startsWith("zh");
  const title = zh ? "终端" : "Terminal";
  return (
    <StatusBarButton
      label={
        workspaceAvailable
          ? title
          : zh
            ? "打开项目后使用终端"
            : "Open a project to use Terminal"
      }
      aria-disabled={!workspaceAvailable}
      onClick={() => {
        if (workspaceAvailable)
          onOpenPanel("yomni.terminal.panel", title, "bottom");
      }}
    >
      <Terminal size={14} aria-hidden />
    </StatusBarButton>
  );
}
