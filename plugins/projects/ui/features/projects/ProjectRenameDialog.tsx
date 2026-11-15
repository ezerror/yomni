import { useId, useLayoutEffect, useRef, useState } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { Button } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Pencil } from "@yomni/ui/icons";
import { useProjectDialogText } from "./project-dialog-text";
import { validProjectName } from "./project-dialog-validation";
import { defaultIconAppearance } from "@yomni/ui/icon-appearance";
import { ProjectIdentityField } from "./ProjectIdentityField";
import type { ProjectAppearance } from "@yomni/contracts";
import "./project-dialogs.css";

export function ProjectRenameDialog({
  projectId,
  initialName,
  initialAppearance,
  remote,
  close,
}: {
  projectId: string;
  initialName: string;
  initialAppearance?: ProjectAppearance;
  remote?: boolean;
  close(): void;
}): React.JSX.Element {
  const services = useApplicationServices();
  const text = useProjectDialogText();
  const [name, setName] = useState(initialName);
  const [appearance, setAppearance] = useState(
    initialAppearance ?? { ...defaultIconAppearance },
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const formId = useId();
  useLayoutEffect(() => {
    const timer = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => cancelAnimationFrame(timer);
  }, []);
  return (
    <Dialog
      open
      size="form"
      className="project-name-dialog project-flow-dialog"
      title={text("edit")}
      icon={<Pencil size={16} />}
      onOpenChange={(open) => {
        if (!open && !pending.current) close();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {text("cancel")}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={busy || !validProjectName(name)}
            loading={busy}
          >
            {text("save")}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="project-dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (pending.current || !validProjectName(name)) return;
          pending.current = true;
          setBusy(true);
          setFailed(false);
          void services.projects
            .update(projectId, { name: name.trim(), appearance })
            .then(close)
            .catch((cause) => {
              console.warn("Project rename failed", cause);
              setFailed(true);
            })
            .finally(() => {
              pending.current = false;
              setBusy(false);
            });
        }}
      >
        <ProjectIdentityField
          ref={input}
          label={text("name")}
          value={name}
          appearance={appearance}
          onAppearanceChange={setAppearance}
          remote={remote}
          disabled={busy}
          onChange={(value) => {
            setName(value);
            setFailed(false);
          }}
        />
        {failed && (
          <DialogNotice tone="error">{text("renameFailed")}</DialogNotice>
        )}
      </form>
    </Dialog>
  );
}
