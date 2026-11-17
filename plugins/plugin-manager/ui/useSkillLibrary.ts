import { useCallback, useEffect, useRef, useState } from "react";
import type { SkillView } from "@yomni/contracts/skills";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

export function skillOperationMessage(error: unknown, zh: boolean) {
  const message = String(error);
  if (/different skill already exists/i.test(message))
    return zh
      ? "同名技能已存在，现有文件已保留。请先检查已安装的技能。"
      : "A different skill already uses this name. Existing files were kept. Check installed skills first.";
  if (/permission|grant|provider|no longer available/i.test(message))
    return zh
      ? "请在插件设置中启用技能服务并检查其访问权限，然后重试。"
      : "Enable the skills service and check its access permissions in plugin settings, then retry.";
  return zh
    ? "操作未完成，请检查网络或技能来源后重试。"
    : "The operation could not finish. Check the connection or skill source, then retry.";
}

export function useSkillLibrary() {
  const { skills: client } = useApplicationServices();
  const [skills, setSkills] = useState<readonly SkillView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const active = useRef(true);
  const pending = useRef(false);
  const refresh = useCallback(async () => {
    const result = await client.list();
    if (active.current) setSkills(result);
    return result;
  }, [client]);
  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    void refresh()
      .then((result) => {
        if (!result.some((item) => item.installSource && !item.iconUrl)) return;
        // Keep the local list usable while restoring artwork for older market installs.
        void client
          .withScope({ signal: controller.signal })
          .refresh({ marketMetadata: true })
          .then((updated) => {
            if (active.current && !controller.signal.aborted)
              setSkills(updated);
          })
          .catch((cause) => {
            if (!controller.signal.aborted)
              console.warn("Could not refresh installed skill artwork", cause);
          });
      })
      .catch((cause) => {
        if (active.current) setError(cause);
      })
      .finally(() => {
        if (active.current) setLoading(false);
      });
    return () => {
      active.current = false;
      controller.abort();
    };
  }, [client, refresh]);
  const perform = async (action: () => Promise<unknown>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
      await refresh();
    } catch (cause) {
      console.warn("Skill operation failed", cause);
      if (active.current) setError(cause);
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };
  return {
    client,
    skills,
    loading,
    busy,
    error,
    refresh,
    perform,
    clearError: () => setError(undefined),
  };
}
export type SkillLibrary = ReturnType<typeof useSkillLibrary>;
