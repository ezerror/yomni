import { useEffect, useState } from "react";
import type { ModelProfile } from "@yomni/contracts";
import { DialogNotice } from "@yomni/ui/dialog";
import { ServiceModelsEditor } from "./ServiceModelsEditor";
import { useServiceProfileForm } from "./useServiceProfileForm";

interface Props {
  profile: ModelProfile;
  onChanged(): Promise<void>;
  onDirtyChange(value: boolean): void;
  onBusyChange(value: boolean): void;
}
export function ConnectionDetails(props: Props) {
  const [revision, setRevision] = useState(0);
  return (
    <ConnectionEditor
      key={revision}
      {...props}
      onCancel={() => setRevision((value) => value + 1)}
    />
  );
}
function ConnectionEditor({
  profile,
  onChanged,
  onDirtyChange,
  onBusyChange,
  onCancel,
}: Props & { onCancel(): void }) {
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
      <fieldset disabled={editor.busy} className="model-connection-editor-body">
        <ServiceModelsEditor editor={editor} refined onCancel={onCancel} />
      </fieldset>
      {editor.status && (
        <DialogNotice tone={editor.error ? "error" : "default"}>
          {editor.status}
        </DialogNotice>
      )}
    </div>
  );
}
