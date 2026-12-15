import { useEffect, useRef, useState } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import type { ProjectCloneStatus } from "@yomni/plugin-sdk/projects";
import type { ProjectAppearance } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import {
  repositoryFolderName,
  validProjectDirectoryName,
} from "../../../shared/project-input";
import type { ProjectDialogTextKey } from "./project-dialog-text";

export function useProjectClone(
  added: (
    project?: import("@yomni/plugin-sdk/projects").ProjectReceipt,
  ) => Promise<void>,
  close: () => void,
  appearance: ProjectAppearance,
  saveAccess: (
    project?: import("@yomni/plugin-sdk/projects").ProjectReceipt,
  ) => Promise<void>,
) {
  const services = useApplicationServices();
  const platform = useApplicationPlatform();
  const { i18n } = useTranslation("core");
  const [repository, setRepository] = useState("");
  const [parent, setParent] = useState("");
  const [name, setName] = useState("");
  const [task, setTask] = useState<ProjectCloneStatus>();
  const [starting, setStarting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<ProjectDialogTextKey | "">("");
  const pending = useRef(false);
  const callbacks = useRef({ added, close });
  callbacks.current = { added, close };
  const running = Boolean(
    task && ["queued", "running", "cancelling"].includes(task.status),
  );
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Keep the initiating choice bound to the task, even after "Continue in background".
  async function follow(initial: ProjectCloneStatus) {
    let current = initial;
    while (["queued", "running", "cancelling"].includes(current.status)) {
      await new Promise((resolve) =>
        setTimeout(resolve, mounted.current ? 300 : 1200),
      );
      try {
        current = await services.projects.cloneStatus(initial.id);
        if (mounted.current) setError("");
      } catch {
        if (!mounted.current) return;
        setError("cloneStatusFailed");
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      if (mounted.current) setTask(current);
    }
    if (current.status === "succeeded") {
      if (!mounted.current) return saveAccess(current.project);
      await callbacks.current.added(current.project);
      if (mounted.current) callbacks.current.close();
    } else if (mounted.current) {
      setError(
        current.status === "cancelled"
          ? "cloneCancelled"
          : (current.failure ?? "cloneFailed"),
      );
    }
  }
  return {
    repository,
    parent,
    name,
    task,
    error,
    running,
    busy: starting || picking || running,
    changeRepository(value: string) {
      const previous = repositoryFolderName(repository);
      if (!name || name === previous)
        setName(repositoryFolderName(value).slice(0, 80));
      setRepository(value);
      setError("");
    },
    changeName(value: string) {
      setName(value);
      setError("");
    },
    changeParent(value: string) {
      setParent(value);
      setError("");
    },
    async pick() {
      if (pending.current) return;
      pending.current = true;
      setPicking(true);
      try {
        const selected = (
          await platform.dialogs.pickPaths({ kind: "directory" })
        )[0];
        if (selected) {
          setParent(selected);
          setError("");
        }
      } catch (cause) {
        console.warn("Clone folder picker failed", cause);
        setError("pickFailed");
      } finally {
        pending.current = false;
        setPicking(false);
      }
    },
    async start() {
      if (pending.current || running || !repository.trim() || !parent.trim())
        return;
      if (!validProjectDirectoryName(name)) {
        setError("directoryInvalid");
        return;
      }
      pending.current = true;
      setStarting(true);
      setError("");
      try {
        const initial = await services.projects.cloneRepository({
          repository: repository.trim(),
          parent: parent.trim(),
          name: name.trim(),
          locale: i18n.language,
          appearance,
        });
        if (mounted.current) setTask(initial);
        await follow(initial);
      } catch (cause) {
        if (!mounted.current) return;
        console.warn("Clone could not start", cause);
        setError(
          String(cause).includes("CLONE_PERMISSION_REQUIRED")
            ? "clonePermission"
            : "cloneFailed",
        );
      } finally {
        pending.current = false;
        if (mounted.current) setStarting(false);
      }
    },
    async cancel() {
      if (!task) return;
      try {
        await services.projects.cancelClone(task.id);
      } catch (cause) {
        console.warn("Clone cancellation failed", cause);
        setError("cloneStatusFailed");
      }
    },
  };
}
