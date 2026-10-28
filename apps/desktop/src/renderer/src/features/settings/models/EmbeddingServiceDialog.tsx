import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, RefreshCw, SlidersHorizontal } from "@anypal/ui/icons";
import {
  Button,
  Dialog,
  DialogNotice,
  DialogSection,
  Input,
  Switch,
} from "@anypal/ui";
import type { ModelProfile } from "@anypal/contracts";
import { ServiceProfileFields } from "./ServiceProfileFields";
import {
  selectedModelIds,
  useServiceProfileForm,
} from "./useServiceProfileForm";

/** Embeddings need connection details and model IDs, not chat-model configuration. */
export function EmbeddingServiceDialog({
  profile,
  onClose,
  onSaved,
}: {
  profile: ModelProfile | null;
  onClose(): void;
  onSaved(close: boolean): Promise<void>;
}) {
  const { i18n } = useTranslation("core");
  const label = (zh: string, en: string) =>
    i18n.language.startsWith("zh") ? zh : en;
  const editor = useServiceProfileForm(profile, onSaved, "embedding");
  const [advanced, setAdvanced] = useState(false);
  const [modelId, setModelId] = useState("");
  const selected = selectedModelIds(editor.form.models);
  const candidates = [
    ...new Set([...selected, ...editor.form.availableModels]),
  ];
  const updateSelection = (id: string, enabled: boolean) =>
    editor.update(
      "models",
      (enabled
        ? [...selected, id]
        : selected.filter((value) => value !== id)
      ).join("\n"),
    );
  const add = () => {
    const id = modelId.trim();
    if (!id) return;
    editor.update("availableModels", [
      ...new Set([...editor.form.availableModels, id]),
    ]);
    if (!selected.includes(id)) updateSelection(id, true);
    setModelId("");
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !editor.busy) onClose();
      }}
      size="wide"
      className="embedding-service-dialog"
      title={
        profile
          ? label("编辑向量服务", "Edit embedding service")
          : label("添加向量服务", "Add embedding service")
      }
      description={label(
        "连接兼容 OpenAI 的向量接口，选择供插件使用的模型。",
        "Connect an OpenAI-compatible embedding endpoint and choose models for plugins.",
      )}
      footer={
        <>
          <Button variant="quiet" disabled={editor.busy} onClick={onClose}>
            {label("取消", "Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={editor.busy}
            onClick={() => void editor.save()}
          >
            {label("保存向量服务", "Save embedding service")}
          </Button>
        </>
      }
    >
      <fieldset className="model-service-editor-fields" disabled={editor.busy}>
        <DialogSection
          title={label("连接", "Connection")}
          actions={
            <Button
              variant="quiet"
              size="small"
              aria-expanded={advanced}
              onClick={() => setAdvanced(!advanced)}
            >
              <SlidersHorizontal size={14} />
              {label("高级设置", "Advanced")}
            </Button>
          }
        >
          <ServiceProfileFields editor={editor} advanced={advanced} />
        </DialogSection>
        <section
          className="embedding-dialog-models"
          aria-label={label("向量模型列表", "Embedding model list")}
        >
          <div className="embedding-section-heading">
            <div>
              <h3>{label("向量模型", "Embedding models")}</h3>
              <p>
                {label(
                  "启用的模型可供知识库和其他插件选择。",
                  "Enabled models are available to knowledge and other plugins.",
                )}
              </p>
            </div>
            <Button
              variant="quiet"
              size="small"
              loading={editor.busy}
              onClick={() => void editor.fetchModels()}
            >
              <RefreshCw size={14} />
              {label("获取模型", "Fetch models")}
            </Button>
          </div>
          <div className="embedding-add-model">
            <Input
              label={label("向量模型 ID", "Embedding model ID")}
              value={modelId}
              maxLength={200}
              placeholder="text-embedding-3-small"
              onChange={setModelId}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  add();
                }
              }}
            />
            <Button size="small" disabled={!modelId.trim()} onClick={add}>
              <Plus size={14} />
              {label("添加", "Add")}
            </Button>
          </div>
          {candidates.length ? (
            <div className="embedding-model-rows">
              {candidates.map((id) => (
                <div className="embedding-dialog-row" key={id}>
                  <div className="embedding-dialog-model">
                    <strong>{id}</strong>
                    <Input
                      label={label(
                        `${id} 的显示名称`,
                        `Display name for ${id}`,
                      )}
                      hideLabel
                      value={editor.form.modelConfigurations[id]?.alias ?? ""}
                      placeholder={label(
                        "显示名称（可选）",
                        "Display name (optional)",
                      )}
                      onChange={(alias) =>
                        editor.update("modelConfigurations", {
                          ...editor.form.modelConfigurations,
                          [id]: {
                            ...editor.form.modelConfigurations[id],
                            alias,
                          },
                        })
                      }
                    />
                  </div>
                  <Button
                    variant="quiet"
                    size="small"
                    onClick={() => void editor.test(id)}
                  >
                    {label("测试此模型", "Test model")}
                  </Button>
                  <Button
                    variant="quiet"
                    size="small"
                    aria-label={label(`移除 ${id}`, `Remove ${id}`)}
                    onClick={() => {
                      editor.update(
                        "availableModels",
                        editor.form.availableModels.filter(
                          (value) => value !== id,
                        ),
                      );
                      updateSelection(id, false);
                    }}
                  >
                    {label("移除", "Remove")}
                  </Button>
                  <Switch
                    label={id}
                    checked={selected.includes(id)}
                    onCheckedChange={(enabled) => updateSelection(id, enabled)}
                  />
                </div>
              ))}
            </div>
          ) : (
            <p className="embedding-empty">
              {label(
                "获取模型列表，或输入模型 ID 添加。",
                "Fetch models or add a model ID.",
              )}
            </p>
          )}
        </section>
        {editor.status && (
          <DialogNotice tone={editor.error ? "error" : "default"}>
            {editor.error
              ? label(
                  "操作未完成，请检查地址、密钥和模型 ID 后重试。",
                  "Could not complete the request. Check the address, API key, and model ID, then retry.",
                )
              : editor.status}
          </DialogNotice>
        )}
      </fieldset>
    </Dialog>
  );
}
