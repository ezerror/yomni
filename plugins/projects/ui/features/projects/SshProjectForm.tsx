import { workspaceUri } from "@yomni/plugin-sdk/ssh";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { ApplicationContribution } from "@yomni/ui-runtime";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Input, Select } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { ArrowUp, Folder, Plus, FolderOpen } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import type { SshProfile } from "@yomni/contracts";
import { useProjectDialogText } from "./project-dialog-text";
import { validProjectName } from "./project-dialog-validation";
import "./ssh-connections.css";
export function SshProjectForm({
  active,
  close,
  added,
  children,
}: {
  active: boolean;
  close(): void;
  added(): Promise<void>;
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
    [projectName, setProjectName] = useState("");
  const [directory, setDirectory] = useState<{
      path: string;
      directories: string[];
    }>(),
    [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false),
    [listFailed, setListFailed] = useState(false);
  const pending = useRef(false),
    generation = useRef(0),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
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
      generation.current++;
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
  const browse = (id: string, target?: string) =>
    perform(async () => {
      const version = ++generation.current;
      const result = await services.ssh.browse(id, target);
      if (version === generation.current && mounted.current) {
        setDirectory(result);
        setPath(result.path);
      }
    });
  const select = (id: string) => {
    generation.current++;
    setSelected(id);
    setDirectory(undefined);
    setPath("");
    setProjectName("");
    setFailed(false);
    if (id) void browse(id);
  };
  const name =
    projectName.trim() ||
    path.replace(/\/+$/, "").split("/").pop() ||
    profiles.find((p) => p.id === selected)?.name ||
    "";
  const footer = (
    <Button
      variant="primary"
      loading={busy}
      disabled={
        busy || !selected || !path.startsWith("/") || !validProjectName(name)
      }
      onClick={() =>
        void perform(async () => {
          await services.projects.importDirectory(
            workspaceUri(selected, path.trim()),
            name,
          );
          await added();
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
            />
            <Button
              disabled={busy}
              onClick={() => void browse(selected, path || undefined)}
            >
              <FolderOpen size={14} aria-hidden />
              {t("ssh.browse")}
            </Button>
          </div>
          {directory && (
            <div
              className="ssh-directory-browser"
              role="group"
              aria-label={t("ssh.directory")}
            >
              <Button
                variant="quiet"
                size="small"
                disabled={busy || directory.path === "/"}
                onClick={() =>
                  void browse(
                    selected,
                    directory.path.replace(/\/[^/]+\/?$/, "") || "/",
                  )
                }
              >
                <ArrowUp size={14} aria-hidden />
                {t("ssh.parentDirectory")}
              </Button>
              {directory.directories.map((folder) => (
                <Button
                  key={folder}
                  variant="quiet"
                  size="small"
                  disabled={busy}
                  onClick={() =>
                    void browse(
                      selected,
                      directory.path.replace(/\/$/, "") + "/" + folder,
                    )
                  }
                >
                  <Folder size={14} aria-hidden />
                  <span className="ssh-directory-name">{folder}</span>
                </Button>
              ))}
            </div>
          )}
          <Input
            label={text("name")}
            value={projectName}
            placeholder={name}
            maxLength={80}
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
          slot="pal.app-projects.connection-editor"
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
