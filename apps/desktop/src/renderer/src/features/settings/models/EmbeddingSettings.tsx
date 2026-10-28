import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Pencil, Search, Trash2 } from "@anypal/ui/icons";
import { Button, IconButton, Input, Switch, Tooltip } from "@anypal/ui";
import type { ModelProfile } from "@anypal/contracts";

type LocalModel = Awaited<
  ReturnType<typeof window.pal.models.localEmbeddings>
>[number];
export function EmbeddingSettings({
  models,
  loading,
  profiles,
  busy,
  localBusy,
  onInstall,
  onToggleLocal,
  onEdit,
  onToggle,
  onCopy,
  onDelete,
}: {
  models: readonly LocalModel[];
  loading: boolean;
  profiles: readonly ModelProfile[];
  busy: boolean;
  localBusy: string;
  onInstall(id: string): void;
  onToggleLocal(id: string, enabled: boolean): void;
  onEdit(profile: ModelProfile): void;
  onToggle(profile: ModelProfile): void;
  onCopy(profile: ModelProfile): void;
  onDelete(profile: ModelProfile): void;
}) {
  const { i18n } = useTranslation("core");
  const label = (zh: string, en: string) =>
    i18n.language.startsWith("zh") ? zh : en;
  const [query, setQuery] = useState("");
  const visible = profiles.filter((profile) =>
    [
      profile.name,
      profile.baseUrl,
      ...profile.models,
      ...Object.values(profile.modelConfigurations ?? {}).map(
        (item) => item.alias ?? "",
      ),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <div className="embedding-settings">
      <section
        className="embedding-section"
        aria-label={label("本地向量模型", "Local embedding models")}
      >
        <div className="embedding-section-heading">
          <div>
            <h3>{label("本地 ONNX", "Local ONNX")}</h3>
            <p>
              {label(
                "下载后在本机生成向量。",
                "Generate embeddings on this device after downloading.",
              )}
            </p>
          </div>
        </div>
        <div className="embedding-local-list">
          {loading && models.length === 0 && (
            <p role="status">
              {label("正在加载本地模型…", "Loading local models…")}
            </p>
          )}
          {models.map((model) => (
            <div className="embedding-local-row" key={model.id}>
              <div>
                <strong>{model.label}</strong>
                <small>
                  {model.size} ·{" "}
                  {model.installing
                    ? label("正在下载", "Downloading")
                    : model.installed
                      ? model.enabled
                        ? label("已启用", "Enabled")
                        : label("已停用", "Disabled")
                      : label("未下载", "Not downloaded")}
                </small>
              </div>
              <Button
                size="small"
                variant={model.installed ? "quiet" : "outline"}
                disabled={model.installing || !!localBusy}
                onClick={() =>
                  model.installed
                    ? onToggleLocal(model.id, !model.enabled)
                    : onInstall(model.id)
                }
              >
                {model.installed
                  ? model.enabled
                    ? label("停用", "Disable")
                    : label("启用", "Enable")
                  : model.installing || localBusy === model.id
                    ? label("下载中…", "Downloading…")
                    : label("下载并启用", "Download and enable")}
              </Button>
            </div>
          ))}
        </div>
      </section>
      <section
        className="embedding-section"
        aria-label={label("远程向量服务", "Remote embedding services")}
      >
        <div className="embedding-section-heading">
          <div>
            <h3>{label("远程向量服务", "Remote embedding services")}</h3>
            <p>
              {label(
                "使用兼容 OpenAI 的向量接口。",
                "Use an OpenAI-compatible embedding endpoint.",
              )}
            </p>
          </div>
          <span>
            {label(`${profiles.length} 个服务`, `${profiles.length} services`)}
          </span>
        </div>
        {profiles.length > 1 && (
          <Input
            label={label("搜索向量服务", "Search embedding services")}
            hideLabel
            leftIcon={<Search size={15} />}
            placeholder={label(
              "搜索向量服务或模型",
              "Search services or models",
            )}
            value={query}
            onChange={setQuery}
          />
        )}
        {profiles.length ? (
          visible.length ? (
            <div className="embedding-remote-list">
              {visible.map((profile) => (
                <div className="embedding-remote-row" key={profile.id}>
                  <div className="embedding-remote-info">
                    <strong>{profile.name}</strong>
                    <small>
                      {profile.models.length
                        ? profile.models
                            .map(
                              (id) =>
                                profile.modelConfigurations?.[id]?.alias || id,
                            )
                            .join(" · ")
                        : label("未启用模型", "No models enabled")}
                    </small>
                  </div>
                  <div className="embedding-remote-actions">
                    <Tooltip content={label("编辑", "Edit")}>
                      <IconButton
                        variant="quiet"
                        size="small"
                        aria-label={label(
                          `编辑 ${profile.name}`,
                          `Edit ${profile.name}`,
                        )}
                        disabled={busy}
                        onClick={() => onEdit(profile)}
                      >
                        <Pencil size={15} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip content={label("复制", "Duplicate")}>
                      <IconButton
                        variant="quiet"
                        size="small"
                        aria-label={label(
                          `复制 ${profile.name}`,
                          `Duplicate ${profile.name}`,
                        )}
                        disabled={busy}
                        onClick={() => onCopy(profile)}
                      >
                        <Copy size={15} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip content={label("删除", "Delete")}>
                      <IconButton
                        variant="quiet"
                        size="small"
                        aria-label={label(
                          `删除 ${profile.name}`,
                          `Delete ${profile.name}`,
                        )}
                        disabled={busy}
                        onClick={() => onDelete(profile)}
                      >
                        <Trash2 size={15} />
                      </IconButton>
                    </Tooltip>
                    <Switch
                      label={label(
                        `启用 ${profile.name}`,
                        `Enable ${profile.name}`,
                      )}
                      checked={profile.enabled}
                      disabled={busy}
                      onCheckedChange={() => onToggle(profile)}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="embedding-empty">
              {label("没有匹配的向量服务。", "No matching embedding services.")}
            </p>
          )
        ) : (
          <p className="embedding-empty">
            {label(
              "尚未添加远程向量服务。",
              "No remote embedding services added.",
            )}
          </p>
        )}
      </section>
    </div>
  );
}
