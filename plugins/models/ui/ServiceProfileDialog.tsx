import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { SlidersHorizontal, Plug, Check } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import { Dialog, DialogNotice, DialogSection } from "@yomni/ui/dialog";
import type { ModelProfile } from "@yomni/contracts";
import {
  ServiceModelsEditor,
  preserveModelInputEscape,
} from "./ServiceModelsEditor";
import { ServiceProfileFields } from "./ServiceProfileFields";
import {
  selectedModelIds,
  useServiceProfileForm,
} from "./useServiceProfileForm";

export function ServiceProfileDialog({
  profile,
  purpose,
  onClose,
  onSaved,
  initialPreset,
  connectionOnly = false,
}: {
  profile: ModelProfile | null;
  purpose: "chat" | "embedding";
  onClose(): void;
  onSaved(close: boolean, profileId: string): Promise<void>;
  initialPreset?: string;
  connectionOnly?: boolean;
}) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const editor = useServiceProfileForm(
    profile,
    onSaved,
    purpose,
    initialPreset,
    !connectionOnly,
  );
  const [advanced, setAdvanced] = useState(false);
  return (
    <Dialog
      open
      onEscapeKeyDown={preserveModelInputEscape}
      onOpenChange={(open) => {
        if (!open && !editor.busy) onClose();
      }}
      size={connectionOnly ? "default" : "wide"}
      className={`model-service-ui-dialog${connectionOnly ? " model-connection-settings-dialog" : ""}`}
      icon={
        connectionOnly ? (
          <ModelBrandIcon model={profile?.providerId ?? "custom"} size={21} />
        ) : (
          <Plug size={21} />
        )
      }
      title={
        connectionOnly
          ? zh
            ? "编辑连接设置"
            : "Edit connection settings"
          : t(profile ? "api.editTitle" : "api.add")
      }
      footerStart={
        !connectionOnly && (
          <span className="service-selection-count">
            <Check size={14} />
            {t("models.enabledCount", {
              count: selectedModelIds(editor.form.models).length,
            })}
          </span>
        )
      }
      footer={
        <>
          <Button variant="quiet" disabled={editor.busy} onClick={onClose}>
            {t("settings.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={editor.busy}
            onClick={() => void editor.save()}
          >
            {t("models.saveService")}
          </Button>
        </>
      }
    >
      <fieldset className="model-service-editor-fields" disabled={editor.busy}>
        {connectionOnly ? (
          <>
            <ServiceProfileFields
              editor={editor}
              advanced={advanced}
              connectionOnly
            />
            <Button
              variant="quiet"
              size="small"
              aria-expanded={advanced}
              onClick={() => setAdvanced(!advanced)}
            >
              <SlidersHorizontal size={14} />
              {t("models.advanced")}
            </Button>
          </>
        ) : (
          <>
            <DialogSection
              title={t("models.connection")}
              actions={
                <Button
                  variant="quiet"
                  size="small"
                  aria-expanded={advanced}
                  onClick={() => setAdvanced(!advanced)}
                >
                  <SlidersHorizontal size={14} />
                  {t("models.advanced")}
                </Button>
              }
            >
              <ServiceProfileFields editor={editor} advanced={advanced} />
            </DialogSection>
          </>
        )}
        {editor.status && (
          <DialogNotice tone={editor.error ? "error" : "default"}>
            {editor.status}
          </DialogNotice>
        )}
        {!connectionOnly && <ServiceModelsEditor editor={editor} />}
      </fieldset>
    </Dialog>
  );
}
