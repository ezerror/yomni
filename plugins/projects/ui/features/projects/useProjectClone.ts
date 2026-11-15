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
  added: () => Promise<void>,
  close: () => void,
  appearance: ProjectAppearance,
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
  useEffect(() => {
    if (!task?.id) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const next = await services.projects.cloneStatus(task.id);
        if (!alive) return;
        setTask(next);
        if (next.status === "succeeded") {
          await callbacks.current.added();
          if (alive) callbacks.current.close();
          return;
        }
        if (next.status === "failed" || next.status === "cancelled") {
          setError(
            next.status === "cancelled"
              ? "cloneCancelled"
              : (next.failure ?? "cloneFailed"),
          );
          return;
        }
        timer = setTimeout(() => {
          void poll();
        }, 300);
      } catch (cause) {
        console.warn("Clone progress unavailable", cause);
        if (alive) {
          setError("cloneStatusFailed");
          timer = setTimeout(() => {
            void poll();
          }, 1000);
        }
      }
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [task?.id, services]);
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
        setTask(
          await services.projects.cloneRepository({
            repository: repository.trim(),
            parent: parent.trim(),
            name: name.trim(),
            locale: i18n.language,
            appearance,
          }),
        );
      } catch (cause) {
        console.warn("Clone could not start", cause);
        setError(
          String(cause).includes("CLONE_PERMISSION_REQUIRED")
            ? "clonePermission"
            : "cloneFailed",
        );
      } finally {
        pending.current = false;
        setStarting(false);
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
