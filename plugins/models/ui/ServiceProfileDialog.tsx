import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SlidersHorizontal, Plug } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import { DialogNotice, DialogSection } from "@yomni/ui/dialog";
import type { ModelProfile } from "@yomni/contracts";
import { ServiceModelsEditor } from "./ServiceModelsEditor";
import { ModelServiceDialog } from "./ModelServiceDialog";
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
}: {
  profile: ModelProfile | null;
  purpose: "chat" | "embedding";
  onClose(): void;
  onSaved(close: boolean): Promise<void>;
}) {
  const { t } = useTranslation("core");
  const editor = useServiceProfileForm(profile, onSaved, purpose);
  const [advanced, setAdvanced] = useState(false);
  return (
    <ModelServiceDialog
      title={t(profile ? "api.editTitle" : "api.add")}
      description={t("models.editorHelp")}
      icon={<Plug size={21} />}
      enabledCount={selectedModelIds(editor.form.models).length}
      busy={editor.busy}
      onClose={onClose}
      onSave={() => void editor.save()}
    >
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
      {editor.status && (
        <DialogNotice tone={editor.error ? "error" : "default"}>
          {editor.status}
        </DialogNotice>
      )}
      <ServiceModelsEditor editor={editor} />
    </ModelServiceDialog>
  );
}
