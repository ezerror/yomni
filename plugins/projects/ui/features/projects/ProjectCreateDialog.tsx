import { useId, useLayoutEffect, useRef, useState } from "react";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { Button, Input } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { GitFork, FolderOpen, FolderPlus, Server } from "@yomni/ui/icons";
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
import {
  defaultIconAppearance,
  FolderPreview,
  AppearanceShortcuts,
} from "@yomni/ui/icon-appearance";
import { useLabel } from "@yomni/ui/provider";
import { ProjectAccessPicker, Tabs, TabsList, TabsTrigger } from "@yomni/ui";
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
  const [access, setAccess] =
    useState<import("@yomni/contracts/agent-tools").ProjectAccess>("edit");
  const [kind, setKind] = useState<ProjectKind>("create");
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
    if (kind === "ssh") return;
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
  const label = useLabel();
  const [unsaved, setUnsaved] = useState("");
  const failedAccess = useRef("");
  const finish = () => {
    if (failedAccess.current) setUnsaved(failedAccess.current);
    else close();
  };
  const saveAccess = async (
    project?: import("@yomni/plugin-sdk/projects").ProjectReceipt,
  ) => {
    if (project?.created) {
      try {
        await services.tools.setProjectAccess(project.id, access);
      } catch {
        failedAccess.current = project.id;
      }
    }
  };
  const notifyAdded = async (
    project?: import("@yomni/plugin-sdk/projects").ProjectReceipt,
  ) => {
    await saveAccess(project);
    added?.(project?.id ?? (await services.projects.list()).activeId);
  };
  const clone = useProjectClone(notifyAdded, finish, appearance, saveAccess);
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
      const created =
        kind === "create"
          ? await services.projects.createDirectory(
              parent.trim(),
              name.trim(),
              undefined,
              appearance,
            )
          : await services.projects.importDirectory(
              folder.trim(),
              name.trim(),
              undefined,
              appearance,
            );
      await notifyAdded(created);
      finish();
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
  const preview =
    kind === "clone" ? clone.name : kind === "import" ? importName : createName;
  if (unsaved)
    return (
      <Dialog
        open
        size="form"
        title={label("项目已添加", "Project added")}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={close}>
              {label("关闭", "Close")}
            </Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={async () => {
                setBusy(true);
                failedAccess.current = "";
                await saveAccess({ id: unsaved, created: true });
                setBusy(false);
                finish();
              }}
            >
              {label("重试保存权限", "Retry saving permissions")}
            </Button>
          </>
        }
      >
        <DialogNotice tone="error">
          {label(
            "项目权限尚未保存。请检查工具插件后重试，或在输入框旁选择权限。",
            "Project permissions were not saved. Check the tools plugin and retry, or choose permissions by the composer.",
          )}
        </DialogNotice>
      </Dialog>
    );
  return (
    <SshProjectForm
      active={kind === "ssh"}
      close={finish}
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
            title={text("title")}
            className={
              "project-create-dialog project-flow-dialog project-studio yomni-dialog-studio" +
              (kind === "ssh" ? " ssh-connections-dialog" : "")
            }
            onOpenChange={(open) => {
              if (!open && (!working || clone.running)) close();
            }}
            footer={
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
                    {text(kind === "create" ? "createAction" : "importAction")}
                  </Button>
                )}
              </>
            }
          >
            <Tabs
              value={kind}
              variant="underline"
              onValueChange={(v) => {
                setKind(v as ProjectKind);
                setError("");
              }}
            >
              <TabsList aria-label={text("title")}>
                {(["create", "import", "clone", "ssh"] as const).map(
                  (value) => {
                    const TypeIcon = icons[value];
                    return (
                      <TabsTrigger
                        value={value}
                        key={value}
                        className="project-type-option"
                        disabled={working}
                      >
                        <TypeIcon size={15} />
                        {text(value)}
                      </TabsTrigger>
                    );
                  },
                )}
              </TabsList>
            </Tabs>
            <div className="project-studio-body" data-remote={kind === "ssh"}>
              {kind !== "ssh" && (
                <FolderPreview
                  name={preview.trim() || text("untitled")}
                  value={appearance}
                  caption={kind === "clone" ? "Git" : text("local")}
                />
              )}
              <div className="project-studio-fields" key={kind}>
                {kind === "ssh" ? (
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
                        message={
                          clone.task?.progress?.message ?? text("cloning")
                        }
                      />
                    )}
                    {clone.error && (
                      <DialogNotice tone="error">
                        {text(clone.error)}
                      </DialogNotice>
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
                {kind !== "ssh" && (
                  <AppearanceShortcuts
                    label={text("appearance")}
                    value={appearance}
                    onChange={setAppearance}
                    disabled={working}
                  />
                )}
              </div>
            </div>
            <ProjectAccessPicker
              compact
              value={access}
              disabled={working}
              onChange={setAccess}
            />
          </Dialog>
        );
      }}
    </SshProjectForm>
  );
}
