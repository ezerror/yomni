import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { StatusBarButton } from "@yomni/ui";
import { Server } from "@yomni/ui/icons";

export function SshStatusItem({
  onOpenSettings,
}: {
  onOpenSettings: (section: string) => void;
}) {
  const services = useApplicationServices();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [count, setCount] = useState<number>();
  useEffect(() => {
    const controller = new AbortController();
    const changes = services.ssh.changes(controller.signal);
    const refresh = async () => {
      const profiles = await services.ssh.list();
      if (!controller.signal.aborted)
        setCount(
          profiles.filter((profile) => profile.status === "connected").length,
        );
    };
    void (async () => {
      try {
        await refresh();
        for await (const _ of changes) await refresh();
      } finally {
        await changes.return?.();
      }
    })().catch(() => {});
    return () => controller.abort();
  }, [services]);
  const label = zh ? "远程连接" : "Remote connections";
  const caption =
    count === undefined
      ? "SSH"
      : zh
        ? `${count} 个主机`
        : `${count} ${count === 1 ? "host" : "hosts"}`;
  return (
    <StatusBarButton
      label={`${label} · ${caption}`}
      data-status-active={!!count}
      onClick={() => onOpenSettings("remote")}
    >
      <Server size={13} aria-hidden />
      {caption}
    </StatusBarButton>
  );
}
