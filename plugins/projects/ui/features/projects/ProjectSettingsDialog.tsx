import { Fragment, useId, useLayoutEffect, useRef, useState } from "react";
import type { Project, ProjectDetailsPatch } from "@yomni/contracts";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useApplicationContributions } from "@yomni/ui-runtime";
import { Tabs, TabsList, TabsTrigger } from "@yomni/ui";
import { useTranslation } from "react-i18next";
import { Button, Input } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import {
  defaultIconAppearance,
  FolderPreview,
  AppearanceShortcuts,
} from "@yomni/ui/icon-appearance";
import { SshProjectLocation } from "./SshProjectLocation";
import {
  useProjectDialogText,
  type ProjectDialogTextKey,
} from "./project-dialog-text";
import {
  projectDialogError,
  validProjectName,
} from "./project-dialog-validation";
import "./project-dialogs.css";

export function ProjectSettingsDialog({
  project,
  close,
}: {
  project: Project;
  close(): void;
}): React.JSX.Element {
  const { projects } = useApplicationServices();
  const platform = useApplicationPlatform();
  const { i18n } = useTranslation("core");
  const text = useProjectDialogText();
  const remote = project.source === "ssh";
  const [initial] = useState(project);
  const initialAppearance = initial.appearance ?? defaultIconAppearance;
  const [name, setName] = useState(initial.name);
  const [appearance, setAppearance] = useState(initialAppearance);
  const [path, setPath] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<ProjectDialogTextKey>();
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const formId = useId();
  const nameId = useId();
  const busy = saving || picking;
  const renamed = name.trim() !== initial.name;
  const appearanceChanged =
    appearance.icon !== initialAppearance.icon ||
    appearance.color !== initialAppearance.color;
  const relocated = !remote && path !== undefined && path !== project.path;
  const canSave =
    !busy &&
    validProjectName(name) &&
    (renamed || appearanceChanged || relocated);
  const [tab, setTab] = useState("basic");
  const tools = useApplicationContributions({
    slot: "yomni.app-projects.local-settings",
    context: { projectId: project.id },
    active: !remote,
  });
  const hasTools = !remote && tools.items.length > 0;
  const selected = tab === "tools" && !hasTools ? "basic" : tab;

  useLayoutEffect(() => {
    const timer = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => cancelAnimationFrame(timer);
  }, []);

  const pickDirectory = async () =>
    (await platform.dialogs.pickPaths({ kind: "directory" }))[0];
  const chooseFolder = async () => {
    if (pending.current) return;
    pending.current = true;
    setPicking(true);
    setError(undefined);
    try {
      const selected = await pickDirectory();
      if (selected) setPath(selected);
    } catch (cause) {
      console.warn("Project folder picker failed", cause);
      setError("pickFailed");
    } finally {
      pending.current = false;
      setPicking(false);
    }
  };
  const save = async () => {
    if (pending.current || !canSave) return;
    pending.current = true;
    setSaving(true);
    setError(undefined);
    const patch: ProjectDetailsPatch = {
      ...(renamed && { name: name.trim() }),
      ...(appearanceChanged && { appearance }),
      ...(relocated && { path }),
    };
    try {
      await projects.update(project.id, patch);
      close();
    } catch (cause) {
      console.warn("Project settings could not be saved", cause);
      setError(
        (cause as { code?: string } | null)?.code === "CONFLICT"
          ? "folderInUse"
          : projectDialogError(
              cause,
              relocated ? "relocateFailed" : "renameFailed",
            ),
      );
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      size="form"
      className="project-settings-dialog project-flow-dialog project-studio yomni-dialog-studio"
      title={text("settings")}
      onOpenChange={(open) => {
        if (!open && !pending.current) close();
      }}
      footer={
        <>
          <Button size="small" variant="quiet" disabled={busy} onClick={close}>
            {text("cancel")}
          </Button>
          <Button
            size="small"
            variant="primary"
            type="submit"
            form={formId}
            disabled={!canSave}
            loading={saving}
          >
            {text("save")}
          </Button>
        </>
      }
    >
      <Tabs value={selected} variant="underline" onValueChange={setTab}>
        <TabsList aria-label={text("settings")}>
          <TabsTrigger value="basic">{text("basic")}</TabsTrigger>
          <TabsTrigger value="directory">
            {text("workingDirectory")}
          </TabsTrigger>
          {hasTools && (
            <TabsTrigger value="tools">{text("extensions")}</TabsTrigger>
          )}
        </TabsList>
      </Tabs>
      <div className="project-studio-body">
        <FolderPreview
          name={name.trim() || text("untitled")}
          caption={text(remote ? "remote" : "local")}
          value={appearance}
        />
        <div className="project-studio-fields">
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div hidden={selected !== "basic"}>
              <div className="project-settings-row">
                <label id={`${nameId}-label`} htmlFor={nameId}>
                  {text("name")}
                </label>
                <Input
                  id={nameId}
                  ref={input}
                  label={text("name")}
                  aria-labelledby={`${nameId}-label`}
                  hideLabel
                  value={name}
                  maxLength={80}
                  disabled={busy}
                  onChange={setName}
                />
              </div>
              <AppearanceShortcuts
                label={text("changeAppearanceLabel")}
                locale={i18n.language}
                value={appearance}
                onChange={setAppearance}
                disabled={busy}
              />
            </div>
            {!remote && selected === "directory" && (
              <div className="project-settings-location">
                <div className="project-settings-row">
                  <span>{text("workingDirectory")}</span>
                  <div className="project-settings-value">
                    <span className="project-settings-path">
                      {(path ?? project.path)
                        .split(/(?<=[\\/])/)
                        .map((part, index) => (
                          <Fragment key={index}>
                            <wbr />
                            {part}
                          </Fragment>
                        ))}
                    </span>
                    <Button
                      size="small"
                      disabled={busy}
                      onClick={() => void chooseFolder()}
                    >
                      {text("chooseAgain")}
                    </Button>
                  </div>
                </div>
                {relocated && (
                  <DialogNotice>{text("relocateNotice")}</DialogNotice>
                )}
              </div>
            )}
            {error && <DialogNotice tone="error">{text(error)}</DialogNotice>}
          </form>
          {hasTools && (
            <div hidden={selected !== "tools"}>
              {tools.render(tools.items, {
                projectId: project.id,
                locale: i18n.resolvedLanguage ?? i18n.language,
                disabled: busy,
                pickDirectory,
              })}
            </div>
          )}
          {remote && selected === "directory" && (
            <SshProjectLocation uri={project.path} disabled={busy} />
          )}
        </div>
      </div>
    </Dialog>
  );
}
