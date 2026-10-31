import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Cpu, Plug, SlidersHorizontal } from "@anypal/ui/icons";
import { Button } from "@anypal/ui/primitives";
import { Dialog, DialogNotice, DialogSection } from "@anypal/ui/dialog";
import type { ModelProfile } from "@anypal/contracts";
import { ServiceProfileFields } from "./ServiceProfileFields";
import {
  ServiceModelsEditor,
  preserveModelInputEscape,
} from "./ServiceModelsEditor";
import {
  LocalEmbeddingModels,
  type LocalEmbeddingControls,
} from "./LocalEmbeddingModels";
import {
  selectedModelIds,
  useServiceProfileForm,
} from "./useServiceProfileForm";

export function EmbeddingServiceDialog({
  profile,
  initialLocal = false,
  local,
  onClose,
  onSaved,
}: {
  profile: ModelProfile | null;
  initialLocal?: boolean;
  local: LocalEmbeddingControls;
  onClose(): void;
  onSaved(close: boolean): Promise<void>;
}) {
  const { t } = useTranslation("core");
  const editor = useServiceProfileForm(profile, onSaved, "embedding");
  const [advanced, setAdvanced] = useState(false);
  const [localMode, setLocalMode] = useState(initialLocal);
  const enabledCount = localMode
    ? local.models.filter((model) => model.enabled).length
    : selectedModelIds(editor.form.models).length;
  return (
    <Dialog
      open
      onEscapeKeyDown={preserveModelInputEscape}
      onOpenChange={(open) => {
        if (!open && !editor.busy) onClose();
      }}
      size="wide"
      className="model-service-ui-dialog embedding-service-dialog"
      icon={localMode ? <Cpu size={21} /> : <Plug size={21} />}
      title={t(
        localMode
          ? "embeddingModels.manageLocal"
          : profile
            ? "embeddingModels.edit"
            : "embeddingModels.add",
      )}
      footerStart={
        <span className="service-selection-count">
          <Check size={14} />
          {t("models.enabledCount", { count: enabledCount })}
        </span>
      }
      footer={
        localMode ? (
          <Button variant="primary" onClick={onClose}>
            {t("embeddingModels.done")}
          </Button>
        ) : (
          <>
            <Button variant="quiet" disabled={editor.busy} onClick={onClose}>
              {t("settings.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={editor.busy}
              onClick={() => void editor.save()}
            >
              {t("embeddingModels.save")}
            </Button>
          </>
        )
      }
    >
      <fieldset className="model-service-editor-fields" disabled={editor.busy}>
        <DialogSection
          key={localMode ? "local-connection" : "remote-connection"}
          title={t("models.connection")}
          actions={
            !localMode && (
              <Button
                variant="quiet"
                size="small"
                aria-expanded={advanced}
                onClick={() => setAdvanced(!advanced)}
              >
                <SlidersHorizontal size={14} />
                {t("models.advanced")}
              </Button>
            )
          }
        >
          <ServiceProfileFields
            editor={editor}
            advanced={advanced}
            localMode={localMode}
            onServiceChange={(value) => {
              setLocalMode(value === "onnx");
              if (value !== "onnx" && value !== editor.form.providerId)
                editor.applyPreset(value);
            }}
          />
        </DialogSection>
        {localMode ? (
          <LocalEmbeddingModels {...local} />
        ) : (
          <>
            {editor.status && (
              <DialogNotice tone={editor.error ? "error" : "default"}>
                {editor.error
                  ? t("embeddingModels.requestFailed")
                  : editor.status}
              </DialogNotice>
            )}
            <ServiceModelsEditor editor={editor} />
          </>
        )}
      </fieldset>
    </Dialog>
  );
}
