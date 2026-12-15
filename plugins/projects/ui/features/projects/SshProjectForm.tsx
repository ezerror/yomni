import { workspaceUri } from "@yomni/plugin-sdk/ssh";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { ApplicationContribution } from "@yomni/ui-runtime";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Input, Select } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { Plus, FolderOpen } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import type { SshProfile, ProjectAppearance } from "@yomni/contracts";
import { ProjectIdentityField } from "./ProjectIdentityField";
import { useProjectDialogText } from "./project-dialog-text";
import { validProjectName } from "./project-dialog-validation";
import { SshDirectoryTree, type DirectoryLocation } from "./SshDirectoryTree";
import "./ssh-connections.css";
export function SshProjectForm({
  active,
  close,
  added,
  children,
  appearance,
  onAppearanceChange,
}: {
  active: boolean;
  close(): void;
  added(project?: import("@yomni/plugin-sdk/projects").ProjectReceipt): Promise<void>;
  appearance: ProjectAppearance;
  onAppearanceChange(value: ProjectAppearance): void;
  children(state: {
    body: ReactNode;
    footer: ReactNode;
    busy: boolean;
  }): ReactNode;
}): React.JSX.Element {
  const services = useApplicationServices(),
    { t, i18n } = useTranslation("core"),
    text = useProjectDialogText();
  const [profiles, setProfiles] = useState<readonly SshProfile[]>([]),
    [selected, setSelected] = useState("");
  const [editor, setEditor] = useState(false),
    [path, setPath] = useState(""),
    [selectedPath, setSelectedPath] = useState(""),
    [projectName, setProjectName] = useState("");
  const [saving, setBusy] = useState(false),
    [treeBusy, setTreeBusy] = useState(false),
    [failed, setFailed] = useState(false),
    [listFailed, setListFailed] = useState(false);
  const [location, setLocation] = useState<DirectoryLocation>({ revision: 0 });
  const busy = saving || treeBusy;
  const pending = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const abort = new AbortController();
    const refresh = async () => {
      try {
        const items = await services.ssh.list();
        if (alive) {
          setProfiles(items);
          setListFailed(false);
        }
      } catch {
        if (alive) setListFailed(true);
      }
    };
    void refresh();
    void (async () => {
      try {
        for await (const _ of services.ssh.changes(abort.signal))
          await refresh();
      } catch {
        if (alive) setListFailed(true);
      }
    })();
    return () => {
      alive = false;
      abort.abort();
    };
  }, [active, services]);
  const perform = async (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await action();
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const browse = (target?: string) => {
    setFailed(false);
    setLocation((current) => ({
      path: target,
      revision: current.revision + 1,
    }));
  };
  const choosePath = (value: string) => {
    setSelectedPath(value);
    setPath(value);
  };
  const select = (id: string) => {
    setSelected(id);
    setPath("");
    setSelectedPath("");
    setProjectName("");
    setFailed(false);
    setTreeBusy(!!id);
    if (id) browse();
  };
  const name =
    projectName.trim() ||
    selectedPath.replace(/\/+$/, "").split("/").pop() ||
    profiles.find((p) => p.id === selected)?.name ||
    "";
  const footer = (
    <Button
      variant="primary"
      loading={busy}
      disabled={
        busy ||
        !selected ||
        !selectedPath.startsWith("/") ||
        path.trim() !== selectedPath ||
        !validProjectName(name)
      }
      onClick={() =>
        void perform(async () => {
          const project = await services.projects.importDirectory(
            workspaceUri(selected, selectedPath),
            name,
            undefined,
            appearance,
          );
          await added(project);
          close();
        })
      }
    >
      {text("importAction")}
    </Button>
  );
  const body = (
    <div className="ssh-project-selection">
      <div className="ssh-project-connection">
        <Select
          label={t("ssh.connections")}
          value={selected}
          disabled={busy || editor}
          onValueChange={select}
          options={profiles.map((p) => ({ value: p.id, label: p.name }))}
        />
        <Button disabled={busy || editor} onClick={() => setEditor(true)}>
          <Plus size={14} aria-hidden />
          {t("ssh.new")}
        </Button>
      </div>
      {selected && (
        <>
          <div className="project-folder-field">
            <Input
              label={t("ssh.directory")}
              value={path}
              disabled={busy}
              onChange={setPath}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  browse(path.trim() || undefined);
                }
              }}
            />
            <Button
              disabled={busy}
              onClick={() => browse(path.trim() || undefined)}
            >
              <FolderOpen size={14} aria-hidden />
              {t("ssh.locateDirectory")}
            </Button>
          </div>
          <div className="ssh-directory-browser">
            <SshDirectoryTree
              key={selected + ":" + i18n.language}
              connectionId={selected}
              location={location}
              selectedPath={selectedPath}
              disabled={busy}
              label={t("ssh.directory")}
              rootLabel={t("ssh.filesystem")}
              onSelect={choosePath}
              onError={() => setFailed(true)}
              onLoaded={() => setFailed(false)}
              onBusy={setTreeBusy}
            />
          </div>
          <ProjectIdentityField
            label={text("name")}
            value={projectName}
            placeholder={name}
            appearance={appearance}
            onAppearanceChange={onAppearanceChange}
            remote
            disabled={busy}
            onChange={setProjectName}
          />
        </>
      )}
      {failed && <DialogNotice tone="error">{text("sshFailed")}</DialogNotice>}
      {listFailed && (
        <DialogNotice tone="error">{text("sshListFailed")}</DialogNotice>
      )}
      {editor && (
        <ApplicationContribution
          slot="yomni.app-projects.connection-editor"
          ownerProps={{
            open: true,
            onClose: () => setEditor(false),
            onSaved: (id: string) => {
              setEditor(false);
              void services.ssh
                .list()
                .then((items) => {
                  if (mounted.current) {
                    setProfiles(items);
                    select(id);
                  }
                })
                .catch(() => setListFailed(true));
            },
          }}
          fallback={
            <DialogNotice tone="error">
              {i18n.language.startsWith("zh")
                ? "连接编辑器不可用，请启用 SSH 插件后重试。"
                : "Connection editor unavailable. Enable the SSH plugin and try again."}
              <Button onClick={() => setEditor(false)}>
                {t("ssh.cancelConnection")}
              </Button>
            </DialogNotice>
          }
        />
      )}
    </div>
  );
  return <>{children({ body, footer, busy: busy || editor })}</>;
}
