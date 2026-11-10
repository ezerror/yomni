import { workspaceUri } from "@anypal/plugin-sdk/ssh";
import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Input, Select, Switch } from "@anypal/ui/primitives";
import { DialogNotice } from "@anypal/ui/dialog";
import { Folder, Server } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import type { SshProfile, SshProfileInput } from "@anypal/contracts";
import { useProjectDialogText } from "./project-dialog-text";
import { validProjectName } from "./project-dialog-validation";
import "./ssh-connections.css";

const initial: SshProfileInput = {
  name: "",
  host: "",
  port: 22,
  username: "",
  authMethod: "agent",
};

/** The flow owns the single dialog frame; this form retains its draft across Back. */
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
  const services = useApplicationServices();
  const { t } = useTranslation("core");
  const text = useProjectDialogText();
  const [profiles, setProfiles] = useState<readonly SshProfile[]>([]);
  const [selected, setSelected] = useState<string>();
  const [input, setInput] = useState<SshProfileInput>(initial);
  const [dirty, setDirty] = useState(false);
  const [path, setPath] = useState("");
  const [projectName, setProjectName] = useState("");
  const [directory, setDirectory] = useState<{
    path: string;
    directories: string[];
  }>();
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [connectingId, setConnectingId] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [message, setMessage] = useState("");
  const updateInput = (next: SshProfileInput) => {
    setInput(next);
    setDirty(true);
  };
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const refresh = () => {
      void services.ssh
        .list()
        .then((items) => {
          if (alive) {
            setProfiles(items);
            setListFailed(false);
          }
        })
        .catch((cause) => {
          console.warn("SSH connections could not be loaded", cause);
          if (alive) setListFailed(true);
        });
    };
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [active, services]);
  const perform = async (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    setMessage("");
    try {
      await action();
    } catch (cause) {
      console.warn("SSH project operation failed", cause);
      setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const save = async () => {
    const profile = await services.ssh.save(
      {
        ...input,
        name: input.name.trim() || `${input.username}@${input.host}`,
      },
      selected,
    );
    setSelected(profile.id);
    setDirty(false);
    setProfiles(await services.ssh.list());
    return profile.id;
  };
  const reset = () => {
    setSelected(undefined);
    setInput(initial);
    setDirectory(undefined);
    setPath("");
    setProjectName("");
    setDirty(false);
    setFailed(false);
    setMessage("");
  };
  const select = (profile: SshProfile) => {
    const {
      id,
      hasSavedSecret,
      status: _status,
      error: _error,
      ...values
    } = profile;
    setSelected(id);
    setInput({ ...values, saveSecret: hasSavedSecret });
    setDirectory(undefined);
    setPath("");
    setProjectName("");
    setDirty(false);
    setFailed(false);
    setMessage("");
  };
  const currentId = async () => (selected && !dirty ? selected : save());
  const connect = async (id: string) => {
    setConnectingId(id);
    try {
      await services.ssh.connect(id, input.secret || undefined);
    } finally {
      setConnectingId(undefined);
    }
  };
  const browse = (target?: string) =>
    perform(async () => {
      const id = await currentId();
      await connect(id);
      const result = await services.ssh.browse(id, target);
      setDirectory(result);
      setPath(result.path);
      setInput((value) => ({ ...value, secret: "" }));
    });
  const canConnect = Boolean(
    input.host.trim() &&
      input.username.trim() &&
      input.port >= 1 &&
      input.port <= 65535,
  );
  const name =
    projectName.trim() ||
    path.replace(/\/+$/, "").split("/").pop() ||
    input.name.trim();
  const footer = (
    <Button
      variant="primary"
      loading={busy}
      disabled={
        busy || !canConnect || !path.startsWith("/") || !validProjectName(name)
      }
      onClick={() => {
        void perform(async () => {
          const id = await currentId();
          await connect(id);
          await services.projects.importDirectory(
            workspaceUri(id, path.trim()),
            name,
          );
          await added();
          close();
        });
      }}
    >
      {text("importAction")}
    </Button>
  );
  const body = (
    <div className="ssh-connections-layout">
      <aside aria-label={t("ssh.connections")}>
        <Button disabled={busy} onClick={reset}>
          {t("ssh.new")}
        </Button>
        {profiles.map((profile) => (
          <Button
            key={profile.id}
            disabled={busy}
            aria-pressed={selected === profile.id}
            onClick={() => select(profile)}
          >
            <Server size={15} />
            <span className="ssh-profile-label">
              <strong>{profile.name}</strong>
              <small>
                {profile.username}@{profile.host}:{profile.port}
              </small>
              <small>{t(`ssh.${profile.status}`)}</small>
            </span>
          </Button>
        ))}
      </aside>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (canConnect)
            void perform(async () => {
              await save();
              setMessage(t("ssh.saved"));
            });
        }}
      >
        <fieldset disabled={busy}>
          <div className="ssh-config-import">
            <Input
              label={t("ssh.configAlias")}
              value={alias}
              onChange={setAlias}
              placeholder="my-server"
            />
            <Button
              disabled={busy || !alias.trim()}
              onClick={() => {
                void perform(async () => {
                  setInput(await services.ssh.importConfig(alias.trim()));
                  setSelected(undefined);
                  setDirectory(undefined);
                  setPath("");
                  setDirty(true);
                });
              }}
            >
              {t("ssh.importConfig")}
            </Button>
          </div>
          <Input
            label={t("ssh.name")}
            value={input.name}
            maxLength={80}
            onChange={(name) => updateInput({ ...input, name })}
          />
          <div className="ssh-address-fields">
            <Input
              label={t("ssh.host")}
              required
              value={input.host}
              maxLength={255}
              onChange={(host) => updateInput({ ...input, host })}
              placeholder="server.example.com"
            />
            <Input
              label={t("ssh.port")}
              required
              type="number"
              min={1}
              max={65535}
              value={input.port}
              onChange={(port) => updateInput({ ...input, port: Number(port) })}
            />
          </div>
          <Input
            label={t("ssh.username")}
            required
            value={input.username}
            maxLength={128}
            autoComplete="off"
            onChange={(username) => updateInput({ ...input, username })}
          />
          <div className="mu-field">
            <label>{t("ssh.authentication")}</label>
            <Select
              label={t("ssh.authentication")}
              value={input.authMethod}
              disabled={busy}
              onValueChange={(authMethod) =>
                updateInput({
                  ...input,
                  authMethod: authMethod as SshProfileInput["authMethod"],
                  secret: "",
                })
              }
              options={[
                { value: "agent", label: "SSH Agent" },
                { value: "privateKey", label: t("ssh.privateKey") },
                { value: "password", label: t("ssh.password") },
              ]}
            />
          </div>
          {input.authMethod === "privateKey" && (
            <Input
              label={t("ssh.keyPath")}
              required
              value={input.privateKeyPath ?? ""}
              onChange={(privateKeyPath) =>
                updateInput({ ...input, privateKeyPath })
              }
            />
          )}
          {input.authMethod !== "agent" && (
            <>
              <Input
                label={t(
                  input.authMethod === "password"
                    ? "ssh.password"
                    : "ssh.passphrase",
                )}
                type="password"
                autoComplete="new-password"
                value={input.secret ?? ""}
                placeholder={
                  profiles.find((profile) => profile.id === selected)
                    ?.hasSavedSecret
                    ? t("ssh.savedSecret")
                    : ""
                }
                onChange={(secret) => updateInput({ ...input, secret })}
              />
              <Switch
                showLabel
                label={t("ssh.saveSecret")}
                checked={input.saveSecret ?? false}
                disabled={busy}
                onCheckedChange={(saveSecret) =>
                  updateInput({ ...input, saveSecret })
                }
              />
            </>
          )}
          <Input
            label={t("ssh.jumpHost")}
            value={input.jumpHost ?? ""}
            onChange={(jumpHost) =>
              updateInput({ ...input, jumpHost, jumpProfileId: undefined })
            }
            placeholder="bastion"
          />
          <div className="mu-field">
            <label>{t("ssh.jumpConnection")}</label>
            <Select
              label={t("ssh.jumpConnection")}
              value={input.jumpProfileId ?? "none"}
              disabled={busy}
              onValueChange={(value) =>
                updateInput({
                  ...input,
                  jumpProfileId: value === "none" ? undefined : value,
                  jumpHost: undefined,
                })
              }
              options={[
                { value: "none", label: t("ssh.noJumpConnection") },
                ...profiles
                  .filter(
                    (profile) =>
                      profile.id !== selected &&
                      !profile.jumpHost &&
                      !profile.jumpProfileId,
                  )
                  .map((profile) => ({
                    value: profile.id,
                    label: profile.name,
                  })),
              ]}
            />
          </div>
          <Switch
            showLabel
            label={t("ssh.forwardAgent")}
            checked={input.forwardAgent ?? false}
            disabled={busy}
            onCheckedChange={(forwardAgent) =>
              updateInput({ ...input, forwardAgent })
            }
          />
          <div className="ssh-actions">
            <Button type="submit" disabled={!canConnect}>
              {t("ssh.save")}
            </Button>
            <Button
              disabled={!canConnect}
              onClick={() => {
                void perform(async () => {
                  await connect(await currentId());
                  setInput((value) => ({ ...value, secret: "" }));
                  setMessage(t("ssh.connected"));
                });
              }}
            >
              {t("ssh.connect")}
            </Button>
            {selected && (
              <>
                <Button
                  onClick={() => {
                    void perform(() => services.ssh.disconnect(selected));
                  }}
                >
                  {t("ssh.disconnect")}
                </Button>
                <Button
                  onClick={() => {
                    void perform(async () => {
                      await services.ssh.remove(selected);
                      reset();
                      setProfiles(await services.ssh.list());
                    });
                  }}
                >
                  {t("ssh.remove")}
                </Button>
              </>
            )}
          </div>
          <Input
            label={t("ssh.directory")}
            value={path}
            onChange={setPath}
            placeholder="/home/me/project"
          />
          <Button
            disabled={!canConnect}
            onClick={() => {
              void browse(path || undefined);
            }}
          >
            <Folder size={14} />
            {t("ssh.browse")}
          </Button>
          {directory && (
            <div className="ssh-directory-browser">
              <Button
                disabled={directory.path === "/"}
                onClick={() => {
                  void browse(directory.path.replace(/\/[^/]+\/?$/, "") || "/");
                }}
              >
                {t("ssh.parentDirectory")}
              </Button>
              <span>{directory.path}</span>
              {directory.directories.map((name) => (
                <Button
                  key={name}
                  onClick={() => {
                    void browse(`${directory.path.replace(/\/$/, "")}/${name}`);
                  }}
                >
                  <Folder size={14} />
                  {name}
                </Button>
              ))}
            </div>
          )}
          <Input
            label={text("name")}
            value={projectName}
            maxLength={80}
            placeholder={name}
            onChange={setProjectName}
          />
        </fieldset>
        {connectingId && (
          <Button
            onClick={() => {
              void services.ssh.disconnect(connectingId).catch((cause) => {
                console.warn("SSH cancellation failed", cause);
                setFailed(true);
              });
            }}
          >
            {t("ssh.cancelConnection")}
          </Button>
        )}
        {(failed ||
          profiles.find((profile) => profile.id === selected)?.error) && (
          <DialogNotice tone="error">{text("sshFailed")}</DialogNotice>
        )}
        {listFailed && (
          <DialogNotice tone="error">{text("sshListFailed")}</DialogNotice>
        )}
        {message && <DialogNotice>{message}</DialogNotice>}
      </form>
    </div>
  );
  return <>{children({ body, footer, busy })}</>;
}
