import { SupplierSettings } from "./SupplierSettings";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type { LocalEmbeddingsClient } from "@yomni/plugin-sdk/local-embeddings";

import "./models.css";
import { AgentConnectionsSection } from "./AgentConnectionsSection";
import { useEffect, useState } from "react";
import { Plus } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@yomni/ui/tabs";
import { SettingsPage } from "@yomni/ui/settings";
import { useTranslation } from "react-i18next";
import type { ModelProfile } from "@yomni/contracts";
import { ServiceProfileDialog } from "./ServiceProfileDialog";
import { EmbeddingServiceDialog } from "./EmbeddingServiceDialog";
import { EmbeddingSettings } from "./EmbeddingSettings";
import { isModelTaskCancelled } from "./model-operation-errors";

interface Props {
  readonly initialPage?: string | undefined;
  readonly profiles: readonly ModelProfile[];
  readonly onChanged: () => Promise<void>;
}
export function ModelSettingsPage({
  initialPage,
  profiles,
  onChanged,
}: Props): React.JSX.Element {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const [page, setPage] = useState<"models" | "embedding" | "cli">(
    initialPage === "embedding" ? "embedding" : "models",
  );
  const [addSupplierRequest, setAddSupplierRequest] = useState(0);
  const [addCliRequest, setAddCliRequest] = useState(0);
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
    if (page !== "embedding") return;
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
  }, [page]);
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
      (!p.connection || p.connection.kind === "api") &&
      (page === "embedding"
        ? p.purpose === "embedding"
        : p.purpose !== "embedding"),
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
        page === "embedding"
          ? label(
              "无法更新向量服务，请检查配置后重试。",
              "Could not update the embedding service. Check its configuration and retry.",
            )
          : cause instanceof Error
            ? cause.message
            : String(cause),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="model-settings-view">
      <SettingsPage
        className="api-settings"
        title={t("suppliers.title")}
        actions={
          page === "models" || page === "embedding" ? (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                setEditingLocal(false);
                if (page === "models") setAddSupplierRequest((n) => n + 1);
                else setEditing(null);
              }}
            >
              <Plus size={16} />
              {page === "embedding"
                ? label("添加向量服务", "Add embedding service")
                : t("suppliers.add")}
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={() => setAddCliRequest((value) => value + 1)}
            >
              <Plus size={16} />
              {t("connections.add")}
            </Button>
          )
        }
      >
        <Tabs
          variant="underline"
          value={page}
          onValueChange={(value) => setPage(value as typeof page)}
        >
          <TabsList aria-label={label("模型页面", "Model pages")}>
            <TabsTrigger value="models">{t("suppliers.title")}</TabsTrigger>
            <TabsTrigger value="embedding">
              {label("向量模型", "Embedding models")}
            </TabsTrigger>
            <TabsTrigger value="cli">
              {label("本地 CLI", "Local CLI")}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        {(page === "models" || page === "embedding") && (
          <>
            {(error || (page === "embedding" && localError)) && (
              <p role="alert" className="form-status error">
                {error || localError}
              </p>
            )}
            {notice && (
              <p role="status" className="model-save-toast">
                {notice}
              </p>
            )}
            {page === "embedding" && (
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
                    () =>
                      services.models.setEnabled(profile.id, !profile.enabled),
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
            )}
          </>
        )}
        {page === "cli" && (
          <AgentConnectionsSection
            onChanged={onChanged}
            addRequest={addCliRequest}
          />
        )}
        {page === "models" && (
          <SupplierSettings
            profiles={profiles}
            addRequest={addSupplierRequest}
            onChanged={onChanged}
          />
        )}
        {(editing !== undefined || editingLocal) &&
          (page === "embedding" ? (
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
          ) : (
            <ServiceProfileDialog
              profile={editing ?? null}
              purpose="chat"
              onClose={() => setEditing(undefined)}
              onSaved={async (close) => {
                await onChanged();
                if (close) setEditing(undefined);
                setNotice(t("models.saved"));
              }}
            />
          ))}
        {deleting && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open && !busy) setDeleting(null);
            }}
            className="model-delete-ui-dialog"
            title={
              deleting.purpose === "embedding"
                ? label("删除向量服务", "Delete embedding service")
                : t("api.deleteTitle")
            }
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
                      deleting.purpose === "embedding"
                        ? label("向量服务已删除", "Embedding service deleted")
                        : t("api.deleted"),
                    )
                  }
                >
                  {t("api.confirmDelete")}
                </Button>
              </>
            }
          >
            <DialogNotice tone="warning">
              {deleting.purpose === "embedding"
                ? label(
                    `确定删除向量服务“${deleting.name}”吗？`,
                    `Delete the embedding service “${deleting.name}”?`,
                  )
                : t("api.deletePrompt", { name: deleting.name })}
            </DialogNotice>
          </Dialog>
        )}
      </SettingsPage>
    </div>
  );
}
