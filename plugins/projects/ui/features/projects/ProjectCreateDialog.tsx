import { useId, useLayoutEffect, useRef, useState } from "react";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { Button, Input } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import {
  ArrowLeft,
  GitFork,
  FolderOpen,
  FolderPlus,
  Plus,
  Server,
} from "@yomni/ui/icons";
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
import { Progress } from "@yomni/ui/tasks";
import { useProjectClone } from "./useProjectClone";
import { defaultIconAppearance } from "@yomni/ui/icon-appearance";
import { ProjectIdentityField } from "./ProjectIdentityField";
import "./project-dialogs.css";

type ProjectKind = "create" | "import" | "clone" | "ssh";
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
  const [appearance, setAppearance] = useState({ ...defaultIconAppearance });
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
    if (!kind || kind === "ssh") return;
    const timer = requestAnimationFrame(() => {
      let active = document.activeElement;
      while (active?.shadowRoot?.activeElement)
        active = active.shadowRoot.activeElement;
      // A user may already have chosen another field before the shared input mounts.
      if (active?.closest(".project-dialog-form")) return;
      nameInput.current?.focus();
    });
    return () => cancelAnimationFrame(timer);
  }, [kind]);
  const notifyAdded = async () => {
    const next = await services.projects.list();
    added?.(next.activeId);
  };
  const clone = useProjectClone(notifyAdded, close, appearance);
  const pick = async (method = kind) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const path = (await platform.dialogs.pickPaths({ kind: "directory" }))[0];
      if (!path) return;
      if (method === "create") setParent(path);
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
        if (!kind) setKind("import");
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
        await services.projects.createDirectory(
          parent.trim(),
          name.trim(),
          undefined,
          appearance,
        );
      else
        await services.projects.importDirectory(
          folder.trim(),
          name.trim(),
          undefined,
          appearance,
        );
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
  const icons = {
    create: FolderPlus,
    import: FolderOpen,
    clone: GitFork,
    ssh: Server,
  };
  const Icon = kind ? icons[kind] : Plus;
  return (
    <SshProjectForm
      active={kind === "ssh"}
      close={close}
      added={notifyAdded}
      appearance={appearance}
      onAppearanceChange={setAppearance}
    >
      {({ body, footer, busy: sshBusy }) => {
        const working = busy || sshBusy || clone.busy;
        return (
          <Dialog
            open
            size="form"
            title={text(kind ?? "title")}
            icon={<Icon size={16} />}
            className={
              kind === "ssh"
                ? "project-create-dialog project-flow-dialog ssh-connections-dialog"
                : `project-create-dialog project-flow-dialog${!kind ? " project-method-dialog" : ""}`
            }
            onOpenChange={(open) => {
              if (!open && (!working || clone.running)) close();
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
              kind ? (
                <>
                  <Button
                    disabled={working && !clone.running}
                    onClick={
                      clone.running
                        ? () => {
                            void clone.cancel();
                          }
                        : close
                    }
                  >
                    {text(clone.running ? "cloneCancel" : "cancel")}
                  </Button>
                  {kind === "ssh" ? (
                    footer
                  ) : kind === "clone" ? (
                    clone.running ? (
                      <Button variant="primary" onClick={close}>
                        {text("cloneBackground")}
                      </Button>
                    ) : (
                      <Button
                        variant="primary"
                        type="submit"
                        form={formId}
                        loading={clone.busy}
                        disabled={
                          clone.busy ||
                          !clone.repository.trim() ||
                          !clone.parent.trim() ||
                          !validProjectName(clone.name)
                        }
                      >
                        {text("cloneAction")}
                      </Button>
                    )
                  ) : (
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
              ) : undefined
            }
          >
            {!kind ? (
              <div className="project-type-options">
                {(["create", "import", "clone", "ssh"] as const).map(
                  (value) => {
                    const TypeIcon = icons[value];
                    return (
                      <Button
                        key={value}
                        aria-label={text(value)}
                        className="project-type-option"
                        variant="ghost"
                        disabled={working}
                        onClick={() => {
                          if (value === "import" && !folder)
                            void pick("import");
                          else setKind(value);
                          setError("");
                        }}
                      >
                        <TypeIcon size={19} />
                        <span className="project-method-label">
                          <strong>{text(value)}</strong>
                        </span>
                      </Button>
                    );
                  },
                )}
              </div>
            ) : kind === "ssh" ? (
              body
            ) : kind === "clone" ? (
              <form
                id={formId}
                className="project-dialog-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void clone.start();
                }}
              >
                <Input
                  ref={nameInput}
                  label={text("repository")}
                  value={clone.repository}
                  disabled={clone.busy}
                  onChange={clone.changeRepository}
                  placeholder="https://github.com/owner/repository.git"
                />
                <ProjectIdentityField
                  label={text("folderName")}
                  value={clone.name}
                  appearance={appearance}
                  onAppearanceChange={setAppearance}
                  disabled={clone.busy}
                  onChange={clone.changeName}
                />
                <div className="project-folder-field">
                  <Input
                    label={text("location")}
                    value={clone.parent}
                    disabled={clone.busy}
                    onChange={clone.changeParent}
                  />
                  <Button
                    disabled={clone.busy}
                    onClick={() => {
                      void clone.pick();
                    }}
                  >
                    <FolderOpen size={14} />
                    {text("choose")}
                  </Button>
                </div>
                {clone.running && (
                  <Progress
                    completed={clone.task?.progress?.completed ?? 0}
                    total={clone.task?.progress?.total}
                    message={clone.task?.progress?.message ?? text("cloning")}
                  />
                )}
                {clone.error && (
                  <DialogNotice tone="error">{text(clone.error)}</DialogNotice>
                )}
              </form>
            ) : (
              <form
                id={formId}
                className="project-dialog-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                <ProjectIdentityField
                  ref={nameInput}
                  label={text("name")}
                  value={kind === "create" ? createName : importName}
                  appearance={appearance}
                  onAppearanceChange={setAppearance}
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
