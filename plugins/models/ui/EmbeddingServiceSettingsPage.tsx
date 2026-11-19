import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type { LocalEmbeddingsClient } from "@yomni/plugin-sdk/local-embeddings";

import "./models.css";
import { useEffect, useState } from "react";
import { Plus } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { SettingsPage } from "@yomni/ui/settings";
import { useTranslation } from "react-i18next";
import type { ModelProfile } from "@yomni/contracts";
import { EmbeddingServiceDialog } from "./EmbeddingServiceDialog";
import { EmbeddingSettings } from "./EmbeddingSettings";
import { isModelTaskCancelled } from "./model-operation-errors";

interface Props {
  readonly navigation?: import("react").ReactNode;
  readonly profiles: readonly ModelProfile[];
  readonly onChanged: () => Promise<void>;
}
export function EmbeddingServiceSettingsPage({
  navigation,
  profiles,
  onChanged,
}: Props): React.JSX.Element {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const label = (zh: string, en: string) =>
    i18n.language.startsWith("zh") ? zh : en;
  const [editing, setEditing] = useState<ModelProfile | null | undefined>();
  const [editingLocal, setEditingLocal] = useState(false);
  const [deleting, setDeleting] = useState<ModelProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [localModels, setLocalModels] = useState<
    Awaited<ReturnType<LocalEmbeddingsClient["list"]>>
  >([]);
  const [localLoading, setLocalLoading] = useState(true);
  const [localBusy, setLocalBusy] = useState<string[]>([]);
  const [localError, setLocalError] = useState("");
  useEffect(() => {
    let active = true;
    setLocalLoading(true);
    const refresh = () =>
      void services.localEmbeddings
        .list()
        .then((models) => {
          if (active) setLocalModels(models);
        })
        .catch(() => {
          if (active) setLocalError(t("embeddingModels.loadFailed"));
        })
        .finally(() => {
          if (active) setLocalLoading(false);
        });
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  async function installLocal(model: string) {
    setLocalBusy((current) => [...new Set([...current, model])]);
    setLocalError("");
    try {
      await services.localEmbeddings.install(model);
      setLocalModels(await services.localEmbeddings.list());
      setNotice(label("本地向量模型已就绪", "Local embedding model is ready"));
    } catch (cause) {
      if (isModelTaskCancelled(cause)) return;
      setLocalError(
        label(
          "本地模型未能安装，请检查 uv 是否可用及网络连接后重试。",
          "Could not install the local model. Check uv and your network connection, then retry.",
        ),
      );
    } finally {
      setLocalBusy((current) => current.filter((id) => id !== model));
    }
  }
  async function toggleLocal(model: string, enabled: boolean) {
    setLocalBusy((current) => [...new Set([...current, model])]);
    setLocalError("");
    try {
      await services.localEmbeddings.setEnabled(model, enabled);
      setLocalModels(await services.localEmbeddings.list());
    } catch {
      setLocalError(t("embeddingModels.toggleFailed"));
    } finally {
      setLocalBusy((current) => current.filter((id) => id !== model));
    }
  }
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 2600);
    return () => clearTimeout(timer);
  }, [notice]);
  const apiProfiles = profiles.filter(
    (p) =>
      p.purpose === "embedding" &&
      (!p.connection || p.connection.kind === "api"),
  );
  async function perform(
    action: () => Promise<unknown>,
    message: string,
  ): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      await onChanged();
      setNotice(message);
    } catch (cause) {
      setError(
        label(
          "无法更新向量服务，请检查配置后重试。",
          "Could not update the embedding service. Check its configuration and retry.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="model-settings-view">
      <SettingsPage
        className="api-settings"
        title={label("模型", "Models")}
        actions={
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              setEditingLocal(false);
              setEditing(null);
            }}
          >
            <Plus size={14} />
            {label("添加向量服务", "Add embedding service")}
          </Button>
        }
      >
        {navigation}
        {(error || localError) && (
          <DialogNotice tone="error">{error || localError}</DialogNotice>
        )}
        {notice && (
          <p role="status" className="model-save-toast">
            {notice}
          </p>
        )}
        <EmbeddingSettings
          models={localModels}
          loading={localLoading}
          profiles={apiProfiles}
          busy={busy}
          onEditLocal={() => setEditingLocal(true)}
          onEdit={setEditing}
          onDelete={setDeleting}
          onToggle={(profile) =>
            void perform(
              () => services.models.setEnabled(profile.id, !profile.enabled),
              profile.enabled
                ? label("向量服务已停用", "Embedding service disabled")
                : label("向量服务已启用", "Embedding service enabled"),
            )
          }
          onCopy={(profile) =>
            void perform(
              () =>
                services.models.duplicate(
                  profile.id,
                  t("api.copyName", { name: profile.name }).slice(0, 80),
                ),
              label("向量服务已复制", "Embedding service copied"),
            )
          }
        />
        {(editing !== undefined || editingLocal) && (
          <EmbeddingServiceDialog
            profile={editing ?? null}
            initialLocal={editingLocal}
            local={{
              models: localModels,
              loading: localLoading,
              busy: localBusy,
              error: localError,
              onInstall: (id) => void installLocal(id),
              onToggle: (id, enabled) => void toggleLocal(id, enabled),
            }}
            onClose={() => {
              setEditing(undefined);
              setEditingLocal(false);
            }}
            onSaved={async (close) => {
              await onChanged();
              if (close) {
                setEditing(undefined);
                setEditingLocal(false);
              }
              setNotice(label("向量服务已保存", "Embedding service saved"));
            }}
          />
        )}
        {deleting && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open && !busy) setDeleting(null);
            }}
            className="model-delete-ui-dialog"
            title={label("删除向量服务", "Delete embedding service")}
            footer={
              <>
                <Button
                  variant="quiet"
                  disabled={busy}
                  onClick={() => setDeleting(null)}
                >
                  {t("settings.cancel")}
                </Button>
                <Button
                  data-tone="danger"
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    void perform(
                      async () => {
                        await services.models.delete(deleting.id);
                        setDeleting(null);
                      },
                      label("向量服务已删除", "Embedding service deleted"),
                    )
                  }
                >
                  {t("api.confirmDelete")}
                </Button>
              </>
            }
          >
            <DialogNotice tone="warning">
              {label(
                `确定删除向量服务“${deleting.name}”吗？`,
                `Delete the embedding service “${deleting.name}”?`,
              )}
            </DialogNotice>
          </Dialog>
        )}
      </SettingsPage>
    </div>
  );
}
