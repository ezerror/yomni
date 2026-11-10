import { useId, useLayoutEffect, useRef, useState } from "react";
import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";
import { Button, Input } from "@anypal/ui/primitives";
import { Dialog, DialogNotice } from "@anypal/ui/dialog";
import { Pencil } from "@anypal/ui/icons";
import { useProjectDialogText } from "./project-dialog-text";
import { validProjectName } from "./project-dialog-validation";
import "./project-dialogs.css";

export function ProjectRenameDialog({
  projectId,
  initialName,
  close,
}: {
  projectId: string;
  initialName: string;
  close(): void;
}): React.JSX.Element {
  const services = useApplicationServices();
  const text = useProjectDialogText();
  const [name, setName] = useState(initialName);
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
      title={text("rename")}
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
            .rename(projectId, name.trim())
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
        <Input
          ref={input}
          label={text("name")}
          value={name}
          maxLength={80}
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
