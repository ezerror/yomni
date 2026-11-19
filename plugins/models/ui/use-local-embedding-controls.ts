import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type { LocalEmbeddingModel } from "./LocalEmbeddingModels";
import { isModelTaskCancelled } from "./model-operation-errors";

export function useLocalEmbeddingControls(active: boolean) {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const [models, setModels] = useState<readonly LocalEmbeddingModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  useEffect(() => {
    let alive = true;
    const refresh = () =>
      void services.localEmbeddings
        .list()
        .then((values) => {
          if (alive) {
            setModels(values);
            setLoadError("");
          }
        })
        .catch(() => {
          if (alive) setLoadError(t("embeddingModels.loadFailed"));
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    refresh();
    const timer = active ? setInterval(refresh, 2000) : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [active, services, t]);
  async function perform(id: string, install: boolean, enabled = false) {
    if (busy.includes(id)) return;
    setBusy((values) => [...values, id]);
    setError("");
    try {
      if (install) await services.localEmbeddings.install(id);
      else await services.localEmbeddings.setEnabled(id, enabled);
      setModels(await services.localEmbeddings.list());
    } catch (cause) {
      if (isModelTaskCancelled(cause)) return;
      setError(
        install
          ? i18n.language.startsWith("zh")
            ? "本地模型未能安装，请检查 uv 和网络连接后重试。"
            : "Could not install the local model. Check uv and your network connection, then retry."
          : t("embeddingModels.toggleFailed"),
      );
    } finally {
      setBusy((values) => values.filter((value) => value !== id));
    }
  }
  return {
    models,
    loading,
    busy,
    error: error || loadError,
    onInstall: (id: string) => void perform(id, true),
    onToggle: (id: string, enabled: boolean) =>
      void perform(id, false, enabled),
  };
}
