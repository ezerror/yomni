import { useEffect, useState } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { remotePath } from "@yomni/plugin-sdk/ssh";
import { ApplicationContribution } from "@yomni/ui-runtime";
import { Button, IconButton } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { Check, Copy } from "@yomni/ui/icons";
import { Tooltip } from "@yomni/ui/tooltip";
import { useProjectDialogText } from "./project-dialog-text";

function parseLocation(uri: string) {
  try {
    return remotePath(uri);
  } catch {
    return undefined;
  }
}

export function SshProjectLocation({
  uri,
  disabled,
}: {
  uri: string;
  disabled: boolean;
}) {
  const { ssh } = useApplicationServices();
  const { clipboard } = useApplicationPlatform();
  const text = useProjectDialogText();
  const location = parseLocation(uri);
  const profileId = location?.profileId;
  const [connectionName, setConnectionName] = useState<string | null>();
  const [editing, setEditing] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );

  useEffect(() => {
    if (!profileId || editing) return;
    let active = true;
    void ssh.list().then(
      (profiles) => {
        if (active)
          setConnectionName(
            profiles.find(({ id }) => id === profileId)?.name ?? null,
          );
      },
      () => {
        if (active) setConnectionName(null);
      },
    );
    return () => {
      active = false;
    };
  }, [ssh, profileId, editing]);

  const copyLabel = text(copyState === "copied" ? "pathCopied" : "copyPath");
  const closeEditor = () => setEditing(false);
  return (
    <div className="project-settings-location">
      <div className="project-settings-row">
        <span>{text("sshConnection")}</span>
        <div className="project-settings-value">
          <span className="project-settings-connection-name">
            {connectionName ??
              text(
                profileId && connectionName === undefined
                  ? "connectionLoading"
                  : "connectionUnavailable",
              )}
          </span>
          <Button
            size="small"
            disabled={disabled || !connectionName}
            onClick={() => setEditing(true)}
          >
            {text("manageConnection")}
          </Button>
        </div>
      </div>
      <div className="project-settings-row">
        <span>{text("remoteDirectory")}</span>
        <div className="project-settings-value">
          <span className="project-settings-path">
            {location?.path ?? text("remoteDirectoryUnavailable")}
          </span>
          {location && (
            <Tooltip content={copyLabel}>
              <IconButton
                size="icon"
                variant="quiet"
                aria-label={copyLabel}
                onClick={() => {
                  void clipboard.writeText(location.path).then(
                    () => setCopyState("copied"),
                    () => setCopyState("failed"),
                  );
                }}
              >
                {copyState === "copied" ? (
                  <Check size={14} />
                ) : (
                  <Copy size={14} />
                )}
              </IconButton>
            </Tooltip>
          )}
        </div>
      </div>
      {copyState === "failed" && (
        <DialogNotice tone="error">{text("copyPathFailed")}</DialogNotice>
      )}
      {editing && profileId && (
        <ApplicationContribution
          slot="yomni.app-projects.connection-editor"
          ownerProps={{
            open: true,
            profileId,
            onClose: closeEditor,
            onSaved: closeEditor,
          }}
          fallback={
            <DialogNotice tone="error">
              {text("connectionEditorUnavailable")}
              <Button size="small" onClick={closeEditor}>
                {text("cancel")}
              </Button>
            </DialogNotice>
          }
        />
      )}
    </div>
  );
}
