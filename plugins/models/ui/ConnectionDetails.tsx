import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelProfile } from "@yomni/contracts";
import { ModelButton as Button } from "@yomni/ui/model-controls";
import { DialogNotice } from "@yomni/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@yomni/ui/tabs";
import { ServiceModelsEditor } from "./ServiceModelsEditor";
import { ServiceProfileFields } from "./ServiceProfileFields";
import { useServiceProfileForm } from "./useServiceProfileForm";

export function ConnectionDetails({
  profile,
  onChanged,
  onDirtyChange,
  onBusyChange,
  runtime,
}: {
  profile: ModelProfile;
  onChanged(): Promise<void>;
  onDirtyChange(value: boolean): void;
  onBusyChange(value: boolean): void;
  runtime: React.ReactNode;
}) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [tab, setTab] = useState("models");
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
      <Tabs value={tab} onValueChange={setTab} variant="underline">
        <TabsList aria-label={zh ? "连接详情" : "Connection details"}>
          <TabsTrigger value="models">{zh ? "模型" : "Models"}</TabsTrigger>
          <TabsTrigger value="connection">
            {zh ? "连接" : "Connection"}
          </TabsTrigger>
          <TabsTrigger value="runtime">
            {zh ? "运行引擎" : "Runtime"}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <fieldset disabled={editor.busy} className="model-connection-editor-body">
        {tab === "models" && <ServiceModelsEditor editor={editor} />}
        {tab === "connection" && (
          <ServiceProfileFields editor={editor} advanced />
        )}
        {tab === "runtime" && runtime}
      </fieldset>
      {editor.status && (
        <DialogNotice tone={editor.error ? "error" : "default"}>
          {editor.status}
        </DialogNotice>
      )}
      <footer className="model-connection-save">
        <Button
          variant="primary"
          size="small"
          disabled={!editor.dirty || editor.busy}
          loading={editor.busy}
          onClick={() => void editor.save(false)}
        >
          {t("models.saveService")}
        </Button>
      </footer>
    </div>
  );
}
