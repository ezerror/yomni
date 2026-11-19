import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SlidersHorizontal, Plug, ArrowLeft } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import { DialogNotice, DialogSection } from "@yomni/ui/dialog";
import type { ModelProfile } from "@yomni/contracts";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { ServiceModelDetail } from "./ServiceModelDetail";
import { ServiceModelsEditor } from "./ServiceModelsEditor";
import { ModelServiceDialog } from "./ModelServiceDialog";
import { ServiceProfileFields } from "./ServiceProfileFields";
import { useServiceProfileForm } from "./useServiceProfileForm";

export function ServiceProfileDialog({
  profile,
  purpose,
  onClose,
  onSaved,
}: {
  profile: ModelProfile | null;
  purpose: "chat" | "embedding";
  onClose(): void;
  onSaved(close: boolean): Promise<void>;
}) {
  const { t } = useTranslation("core");
  const editor = useServiceProfileForm(profile, onSaved, purpose);
  const [advanced, setAdvanced] = useState(false);
  const [model, setModel] = useState("");
  return (
    <ModelServiceDialog
      viewKey={model}
      className={`yomni-dialog-editor model-profile-editor ${model ? "model-profile-detail" : ""}`}
      title={
        model
          ? editor.form.modelConfigurations[model]?.alias || model
          : profile?.name || t(profile ? "api.editTitle" : "api.add")
      }
      description={model ? profile?.name || editor.form.providerId : undefined}
      footerStart={
        model ? (
          <Button
            variant="quiet"
            disabled={editor.busy}
            onClick={() => setModel("")}
          >
            <ArrowLeft size={14} />
            {t("models.backToService")}
          </Button>
        ) : undefined
      }
      icon={
        profile ? (
          <ModelBrandIcon model={editor.form.providerId} size={24} />
        ) : (
          <Plug size={20} />
        )
      }
      busy={editor.busy}
      onClose={onClose}
      onSave={() => void editor.save()}
    >
      {model ? (
        <ServiceModelDetail key={model} id={model} editor={editor} />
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
          <ServiceModelsEditor editor={editor} onConfigure={setModel} />
        </>
      )}
      {editor.status && (
        <DialogNotice tone={editor.error ? "error" : "default"}>
          {editor.status}
        </DialogNotice>
      )}
    </ModelServiceDialog>
  );
}
