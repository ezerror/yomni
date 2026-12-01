import { useEffect, useMemo, useRef, useState } from "react";
import { localizeMetadata } from "@yomni/contracts";
import type {
  WorkPowerPolicy,
  WorkPowerPreferences,
  WorkPowerState,
} from "@yomni/contracts/platform-window";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { createFrontendServiceHandle } from "@yomni/plugin-sdk/frontend-services";
import { useTranslation } from "react-i18next";

const copy = {
  heading: { title: "Power", locales: { zh: { title: "电源" } } },
  label: {
    title: "Keep computer awake",
    locales: { zh: { title: "防止电脑休眠" } },
  },
  on: { title: "On", locales: { zh: { title: "开启" } } },
  agent: { title: "Agent", locales: { zh: { title: "Agent" } } },
  off: { title: "Off", locales: { zh: { title: "关闭" } } },
  onDescription: {
    title: "Keep awake while Yomni is open",
    locales: { zh: { title: "Yomni 打开时保持唤醒" } },
  },
  agentDescription: {
    title: "Keep awake during agent work",
    locales: { zh: { title: "Agent 工作时保持唤醒" } },
  },
  agentAcDescription: {
    title: "Keep awake during agent work on AC power",
    locales: { zh: { title: "接通电源且 Agent 工作时保持唤醒" } },
  },
  offDescription: {
    title: "Follow the system sleep settings",
    locales: { zh: { title: "按系统设置正常休眠" } },
  },
  active: { title: "Active", locales: { zh: { title: "生效中" } } },
  inactive: { title: "Inactive", locales: { zh: { title: "未生效" } } },
  acOnly: {
    title: "Agent mode only when plugged in",
    locales: { zh: { title: "Agent 模式仅在接通电源时生效" } },
  },
  error: {
    title: "Could not save the sleep setting. Try again.",
    locales: { zh: { title: "无法保存休眠设置，请重试。" } },
  },
};

export function useWorkPower() {
  const { i18n } = useTranslation("core");
  const { services } = useApplicationPlatform();
  const service = useMemo(
    () => createFrontendServiceHandle(services, "workPower"),
    [services],
  );
  const [state, setState] = useState<WorkPowerState>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const initial = revision.current;
    const changes = service.subscribe("stateChanged", options);
    void service
      .call("state", {}, options)
      .then((value) => {
        if (!options.signal.aborted && revision.current === initial)
          setState(value as WorkPowerState);
      })
      .catch(() => {});
    void (async () => {
      for await (const value of changes) {
        if (options.signal.aborted) break;
        revision.current++;
        setState(value as WorkPowerState);
      }
    })().catch(() => {});
    return () => controller.abort();
  }, [service]);

  async function configure(patch: Partial<WorkPowerPreferences>) {
    setSaving(true);
    setFailed(false);
    const requested = revision.current;
    try {
      const next = await service.call("configure", patch);
      if (revision.current === requested) setState(next as WorkPowerState);
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      setSaving(false);
    }
  }

  const text = (key: keyof typeof copy) =>
    localizeMetadata(copy[key], i18n.language).title;
  return {
    state,
    saving,
    failed,
    configure,
    clearError: () => setFailed(false),
    text,
    describePolicy: (policy: WorkPowerPolicy) =>
      text(
        policy === "agent" && state?.agentOnAcOnly
          ? "agentAcDescription"
          : `${policy}Description`,
      ),
  };
}
