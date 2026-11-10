import { useId, useLayoutEffect, useRef, useState } from "react";
import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";
import { Button, Input } from "@anypal/ui/primitives";
import { Dialog, DialogNotice } from "@anypal/ui/dialog";
import {
  ArrowLeft,
  ChevronRight,
  FolderOpen,
  FolderPlus,
  Plus,
  Server,
} from "@anypal/ui/icons";
import { SshProjectForm } from "./SshProjectForm";
import {
  useProjectDialogText,
  type ProjectDialogTextKey,
} from "./project-dialog-text";
import {
  projectDialogError,
  validProjectDirectoryName,
  validProjectName,
} from "./project-dialog-validation";
import "./project-dialogs.css";

type ProjectKind = "create" | "import" | "ssh";
export function ProjectCreateDialog({
  close,
  added,
}: {
  close(): void;
  added?: ((id: string) => void) | undefined;
}): React.JSX.Element {
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  const text = useProjectDialogText();
  const [kind, setKind] = useState<ProjectKind | null>(null);
  const [createName, setCreateName] = useState("");
  const [importName, setImportName] = useState("");
  const [parent, setParent] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ProjectDialogTextKey | "">("");
  const pending = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const formId = useId();
  useLayoutEffect(() => {
    if (kind !== "create" && kind !== "import") return;
    const timer = requestAnimationFrame(() => nameInput.current?.focus());
    return () => cancelAnimationFrame(timer);
  }, [kind]);
  const notifyAdded = async () => {
    const next = await services.projects.list();
    added?.(next.activeId);
  };
  const pick = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const path = (await platform.dialogs.pickPaths({ kind: "directory" }))[0];
      if (!path) return;
      if (kind === "create") setParent(path);
      else {
        const previousDefault =
          folder
            .replace(/[\\/]+$/, "")
            .split(/[\\/]/)
            .pop() ?? "";
        if (!importName || importName === previousDefault)
          setImportName(
            (
              path
                .replace(/[\\/]+$/, "")
                .split(/[\\/]/)
                .pop() || path
            ).slice(0, 80),
          );
        setFolder(path);
      }
    } catch (cause) {
      console.warn("Project folder picker failed", cause);
      setError("pickFailed");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const submit = async () => {
    if (pending.current || (kind !== "create" && kind !== "import")) return;
    const name = kind === "create" ? createName : importName;
    if (!validProjectName(name)) {
      setError("nameInvalid");
      return;
    }
    if (kind === "create" && !validProjectDirectoryName(name)) {
      setError("directoryInvalid");
      return;
    }
    if (!(kind === "create" ? parent : folder).trim()) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      if (kind === "create")
        await services.projects.createDirectory(parent.trim(), name.trim());
      else await services.projects.importDirectory(folder.trim(), name.trim());
      await notifyAdded();
      close();
    } catch (cause) {
      console.warn("Project creation failed", cause);
      setError(
        projectDialogError(
          cause,
          kind === "create" ? "createFailed" : "importFailed",
        ),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const icons = { create: FolderPlus, import: FolderOpen, ssh: Server };
  const Icon = kind ? icons[kind] : Plus;
  return (
    <SshProjectForm active={kind === "ssh"} close={close} added={notifyAdded}>
      {({ body, footer, busy: sshBusy }) => {
        const working = busy || sshBusy;
        return (
          <Dialog
            open
            size="form"
            title={text(kind ?? "title")}
            icon={<Icon size={16} />}
            className={
              kind === "ssh"
                ? "project-create-dialog ssh-connections-dialog"
                : "project-create-dialog"
            }
            onOpenChange={(open) => {
              if (!open && !working) close();
            }}
            footerStart={
              kind && (
                <Button
                  variant="ghost"
                  className="project-dialog-back"
                  disabled={working}
                  onClick={() => {
                    setKind(null);
                    setError("");
                  }}
                >
                  <ArrowLeft size={14} />
                  {text("back")}
                </Button>
              )
            }
            footer={
              <>
                <Button disabled={working} onClick={close}>
                  {text("cancel")}
                </Button>
                {kind === "ssh"
                  ? footer
                  : kind && (
                      <Button
                        variant="primary"
                        type="submit"
                        form={formId}
                        loading={busy}
                        disabled={
                          working ||
                          !validProjectName(
                            kind === "create" ? createName : importName,
                          ) ||
                          !(kind === "create" ? parent : folder).trim()
                        }
                      >
                        {text(
                          kind === "create" ? "createAction" : "importAction",
                        )}
                      </Button>
                    )}
              </>
            }
          >
            {!kind ? (
              <div className="project-type-options">
                {(["create", "import", "ssh"] as const).map((value) => {
                  const TypeIcon = icons[value];
                  return (
                    <Button
                      key={value}
                      className="project-type-option"
                      variant="ghost"
                      onClick={() => {
                        setKind(value);
                        setError("");
                      }}
                    >
                      <TypeIcon size={16} />
                      <span>{text(value)}</span>
                      <ChevronRight size={14} />
                    </Button>
                  );
                })}
              </div>
            ) : kind === "ssh" ? (
              body
            ) : (
              <form
                id={formId}
                className="project-dialog-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                <Input
                  ref={nameInput}
                  label={text("name")}
                  value={kind === "create" ? createName : importName}
                  maxLength={80}
                  disabled={working}
                  onChange={(value) => {
                    if (kind === "create") setCreateName(value);
                    else setImportName(value);
                    setError("");
                  }}
                />
                <div className="project-folder-field">
                  <Input
                    label={text(kind === "create" ? "location" : "folder")}
                    value={kind === "create" ? parent : folder}
                    disabled={working}
                    onChange={(value) => {
                      if (kind === "create") setParent(value);
                      else setFolder(value);
                      setError("");
                    }}
                  />
                  <Button
                    disabled={working}
                    onClick={() => {
                      void pick();
                    }}
                  >
                    <FolderOpen size={14} />
                    {text("choose")}
                  </Button>
                </div>
                {error && (
                  <DialogNotice tone="error">{text(error)}</DialogNotice>
                )}
              </form>
            )}
          </Dialog>
        );
      }}
    </SshProjectForm>
  );
}
