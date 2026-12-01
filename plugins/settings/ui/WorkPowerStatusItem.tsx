import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WorkPowerStatus } from "@yomni/contracts/platform-window";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { createFrontendServiceHandle } from "@yomni/plugin-sdk/frontend-services";
import { StatusBarButton } from "@yomni/ui";
import { Coffee } from "@yomni/ui/icons";

export function WorkPowerStatusItem({
  onOpenSettings,
}: {
  onOpenSettings: (section: string) => void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const { services } = useApplicationPlatform();
  const service = useMemo(
    () => createFrontendServiceHandle(services, "workPower"),
    [services],
  );
  const [status, setStatus] = useState<WorkPowerStatus>();
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const changes = service.subscribe("changed", options);
    let received = false;
    void service
      .call("status", {}, options)
      .then((value) => {
        if (!received && !options.signal.aborted)
          setStatus(value as WorkPowerStatus);
      })
      .catch(() => {});
    void (async () => {
      for await (const value of changes) {
        if (options.signal.aborted) break;
        received = true;
        setStatus(value as WorkPowerStatus);
      }
    })().catch(() => {});
    return () => controller.abort();
  }, [service]);
  if (!status) return null;
  const text = status.active
    ? zh
      ? "保持唤醒中"
      : "Keeping awake"
    : status.mode === "never"
      ? zh
        ? "关闭"
        : "Off"
      : zh
        ? "待命"
        : "Idle";
  return (
    <StatusBarButton
      label={`${zh ? "防休眠" : "Prevent sleep"} · ${text}`}
      data-status-active={status.active}
      onClick={() => onOpenSettings("general")}
    >
      <Coffee size={13} aria-hidden />
      {text}
    </StatusBarButton>
  );
}
