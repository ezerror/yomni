import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { isRemotePath, remotePath } from "@yomni/plugin-sdk/ssh";
import { IconButton } from "@yomni/ui/primitives";
import { Tooltip } from "@yomni/ui/tooltip";
import { Check, Copy, Monitor, Server } from "@yomni/ui/icons";

interface WorkspaceLocation {
  remote: boolean;
  path?: string;
  connection?: string;
}

export function ComposerWorkspaceLocation({
  projectId,
}: {
  projectId: string;
}) {
  const { projects, ssh } = useApplicationServices();
  const { clipboard } = useApplicationPlatform();
  const { i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language).startsWith("zh");
  const [location, setLocation] = useState<WorkspaceLocation | null>();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );

  useEffect(() => {
    const controller = new AbortController();
    const scope = { projectId, signal: controller.signal };
    void (async () => {
      const project = await projects.get(projectId, scope);
      if (scope.signal.aborted) return;
      if (project.source !== "ssh" && !isRemotePath(project.path)) {
        setLocation({ remote: false, path: project.path });
        return;
      }
      let target: ReturnType<typeof remotePath>;
      try {
        target = remotePath(project.path);
      } catch {
        setLocation({ remote: true });
        return;
      }
      const profiles = await ssh
        .withScope(scope)
        .list()
        .catch(() => []);
      if (scope.signal.aborted) return;
      const connection = profiles.find(
        ({ id }) => id === target.profileId,
      )?.name;
      setLocation({
        remote: true,
        path: target.path,
        ...(connection ? { connection } : {}),
      });
    })().catch(() => {
      if (!scope.signal.aborted) setLocation(null);
    });
    return () => controller.abort();
  }, [projectId, projects, ssh]);

  if (location === undefined) return null;
  const unavailable = zh
    ? "无法读取工作目录，请重试"
    : "Could not read the working directory. Try again.";
  if (!location) return <p role="status">{unavailable}</p>;
  const title = location.remote
    ? (location.connection ?? (zh ? "SSH 远端" : "Remote SSH"))
    : zh
      ? "此计算机"
      : "This computer";
  const copyLabel =
    copyState === "copied"
      ? zh
        ? "已复制路径"
        : "Path copied"
      : zh
        ? "复制路径"
        : "Copy path";
  const LocationIcon = location.remote ? Server : Monitor;
  const path = location.path;
  return (
    <div className="composer-workspace-location">
      <LocationIcon size={15} aria-hidden />
      <div className="composer-workspace-location-detail">
        <span>{title}</span>
        <code>{path ?? unavailable}</code>
      </div>
      {path && (
        <Tooltip content={copyLabel}>
          <IconButton
            variant="quiet"
            size="icon"
            aria-label={copyLabel}
            onClick={() => {
              void clipboard.writeText(path).then(
                () => setCopyState("copied"),
                () => setCopyState("failed"),
              );
            }}
          >
            {copyState === "copied" ? <Check size={14} /> : <Copy size={14} />}
          </IconButton>
        </Tooltip>
      )}
      {copyState === "failed" && (
        <p className="composer-workspace-location-error" role="status">
          {zh
            ? "复制失败，请选中路径后手动复制"
            : "Could not copy the path. Select it to copy it manually."}
        </p>
      )}
    </div>
  );
}
