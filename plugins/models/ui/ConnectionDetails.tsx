import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { ModelProfile } from "@yomni/contracts";
import { ModelButton as Button } from "@yomni/ui/model-controls";
import { DialogNotice } from "@yomni/ui/dialog";
import { ProviderAccountUsage } from "./ProviderAccountUsage";
import { ServiceModelsEditor } from "./ServiceModelsEditor";
import { useServiceProfileForm } from "./useServiceProfileForm";

export function ConnectionDetails({
  profile,
  onChanged,
  onDirtyChange,
  onBusyChange,
}: {
  profile: ModelProfile;
  onChanged(): Promise<void>;
  onDirtyChange(value: boolean): void;
  onBusyChange(value: boolean): void;
}) {
  const { t } = useTranslation("core");
  const editor = useServiceProfileForm(profile, async () => {
    await onChanged();
  });
  useEffect(() => {
    onDirtyChange(editor.dirty);
  }, [editor.dirty]);
  useEffect(() => {
    onBusyChange(editor.busy);
  }, [editor.busy]);
  useEffect(
    () => () => {
      onDirtyChange(false);
      onBusyChange(false);
    },
    [],
  );
  return (
    <div className="model-connection-editor-v2">
      {profile.purpose !== "embedding" && (
        <ProviderAccountUsage profile={profile} />
      )}
      <fieldset disabled={editor.busy} className="model-connection-editor-body">
        <ServiceModelsEditor editor={editor} />
      </fieldset>
      {editor.status && (
        <DialogNotice tone={editor.error ? "error" : "default"}>
          {editor.status}
        </DialogNotice>
      )}
      {editor.dirty && (
        <footer className="model-connection-save">
          <Button
            variant={editor.dirty ? "primary" : "outline"}
            size="small"
            disabled={!editor.dirty || editor.busy}
            loading={editor.busy}
            onClick={() => void editor.save(false)}
          >
            {t("models.saveService")}
          </Button>
        </footer>
      )}
    </div>
  );
}
