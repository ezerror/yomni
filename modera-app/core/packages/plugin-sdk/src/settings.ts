import { useEffect, useRef, useState, type SetStateAction } from "react";
import { usePluginSnapshot } from "./react";
import { pal } from "./frontend-pal";
import type {
  PluginConfigSnapshot,
  PluginConfigValues,
} from "@modera/contracts";

// Configuration writes and settings actions share the surface's request channel.
let requests: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const result = requests.then(work);
  requests = result.catch(() => {});
  return result;
}

export function useSettings({ autoSave = false }: { autoSave?: boolean } = {}) {
  const { snapshot, error } = usePluginSnapshot();
  const [config, setConfig] = useState<PluginConfigSnapshot>();
  const [values, setDraft] = useState<PluginConfigValues>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const current = useRef<PluginConfigSnapshot | undefined>(undefined);
  const draft = useRef<PluginConfigValues>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  const flush = useRef<() => Promise<void>>(async () => {});
  const zh = snapshot?.locale.startsWith("zh") ?? true;

  useEffect(() => {
    if (!current.current && snapshot) {
      const data = snapshot.view.data as { config: PluginConfigSnapshot };
      current.current = data.config;
      draft.current = data.config.values;
      setConfig(data.config);
      setDraft(data.config.values);
    }
  }, [snapshot]);

  const save = async () => {
    clearTimeout(timer.current);
    const next = draft.current;
    if (!current.current) return;
    await serial(async () => {
      const previous = current.current!;
      if (JSON.stringify(next) === JSON.stringify(previous.values)) return;
      try {
        await pal.settings.save(previous.revision, next, "global");
        const saved = await pal.settings.read("global");
        current.current = saved;
        if (mounted.current) {
          setConfig(saved);
          if (draft.current === next) {
            setFailed(false);
            setMessage(zh ? "已保存" : "Saved");
          }
        }
      } catch (cause) {
        if (mounted.current) {
          setFailed(true);
          setMessage(String(cause));
        }
      }
    });
  };
  flush.current = save;
  const setValues = (action: SetStateAction<PluginConfigValues>) => {
    const next = typeof action === "function" ? action(draft.current) : action;
    const changed = [
      ...new Set([...Object.keys(next), ...Object.keys(draft.current)]),
    ].filter((key) => next[key] !== draft.current[key]);
    if (!changed.length) return;
    draft.current = next;
    setDraft(next);
    setMessage("");
    setFailed(false);
    if (autoSave) {
      clearTimeout(timer.current);
      // Toggles commit promptly; typed input is coalesced while editing.
      const delay = changed.some((key) => typeof next[key] !== "boolean")
        ? 450
        : 0;
      timer.current = setTimeout(() => void flush.current(), delay);
    }
  };
  useEffect(() => {
    mounted.current = true;
    const onBlur = () => {
      if (autoSave) void flush.current();
    };
    window.addEventListener("focusout", onBlur);
    return () => {
      window.removeEventListener("focusout", onBlur);
      clearTimeout(timer.current);
      if (autoSave) void flush.current();
      mounted.current = false;
    };
  }, [autoSave]);
  useEffect(() => {
    if (!message || failed) return;
    const timeout = setTimeout(() => setMessage(""), 2200);
    return () => clearTimeout(timeout);
  }, [message, failed]);
  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setMessage("");
    setFailed(false);
    try {
      await task();
    } catch (cause) {
      setMessage(String(cause));
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return {
    snapshot,
    config,
    values,
    setValues,
    busy,
    message,
    setMessage,
    failed,
    error,
    zh,
    run,
    save,
  };
}
export async function settingsAction<T>(
  id: string,
  value?: unknown,
): Promise<T> {
  return serial(
    async () =>
      (await pal.settings.action(
        id,
        value === undefined ? undefined : JSON.stringify(value),
      )) as T,
  );
}
