import { workspaceUri } from "@anypal/plugin-sdk/ssh";
import { workbenchServices } from "../../services";
import { useEffect, useState } from "react";
import { Button } from "@anypal/ui/primitives";
import { Dialog } from "@anypal/ui/dialog";
import { useTranslation } from "react-i18next";
import type { SshProfile, SshProfileInput } from "@anypal/contracts";
import "./ssh-connections.css";

const initial: SshProfileInput = {
  name: "",
  host: "",
  port: 22,
  username: "",
  authMethod: "agent",
};
export function SshConnectionsDialog({
  close,
  added,
}: {
  close(): void;
  added(): Promise<void>;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const [profiles, setProfiles] = useState<readonly SshProfile[]>([]);
  const [selected, setSelected] = useState<string>();
  const [input, setInput] = useState<SshProfileInput>(initial);
  const [dirty, setDirty] = useState(false);
  const updateInput = (next: SshProfileInput) => {
    setInput(next);
    setDirty(true);
  };
  const [path, setPath] = useState("");
  const [directory, setDirectory] = useState<{
    path: string;
    directories: string[];
  }>();
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);
  const [connectingId, setConnectingId] = useState<string>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const refresh = async () => setProfiles(await workbenchServices().ssh.list());
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void workbenchServices()
        .ssh.list()
        .then((items) => {
          if (active) setProfiles(items);
        })
        .catch((cause) => {
          if (active) setError(String(cause));
        });
    };
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
      await refresh().catch(() => {});
    }
  };
  const save = async () => {
    const profile = await workbenchServices().ssh.save(
      {
        ...input,
        name: input.name.trim() || `${input.username}@${input.host}`,
      },
      selected,
    );
    setSelected(profile.id);
    setDirty(false);
    return profile.id;
  };
  const select = (profile: SshProfile) => {
    setDirectory(undefined);
    setPath("");
    setSelected(profile.id);
    const {
      id: _id,
      hasSavedSecret: _saved,
      status: _status,
      error: _error,
      ...values
    } = profile;
    setInput({ ...values, saveSecret: profile.hasSavedSecret });
    setDirty(false);
    setError("");
    setMessage("");
  };
  // Unchanged saved profiles can connect without replacing their encrypted credentials.
  const currentId = async () => (selected && !dirty ? selected : save());
  const connectProfile = async (id: string) => {
    setConnectingId(id);
    try {
      await workbenchServices().ssh.connect(id, input.secret || undefined);
    } finally {
      setConnectingId(undefined);
    }
  };
  const browse = (target?: string) =>
    perform(async () => {
      const id = await currentId();
      await connectProfile(id);
      const result = await workbenchServices().ssh.browse(id, target);
      setDirectory(result);
      setPath(result.path);
      setInput((value) => ({ ...value, secret: "" }));
    });
  return (
    <Dialog
      open
      title={t("ssh.title")}
      className="ssh-connections-dialog"
      footer={
        <Button
          type="button"
          disabled={
            busy || !path.startsWith("/") || !input.host || !input.username
          }
          onClick={() => {
            void perform(async () => {
              const id = await currentId();
              await connectProfile(id);
              await workbenchServices().projects.importDirectory(
                workspaceUri(id, path),
                input.name.trim() || undefined,
              );
              await added();
              close();
            });
          }}
        >
          {t("ssh.addProject")}
        </Button>
      }
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <div className="ssh-connections-layout">
        <aside aria-label={t("ssh.connections")}>
          <Button
            disabled={busy}
            onClick={() => {
              setSelected(undefined);
              setInput(initial);
              setDirectory(undefined);
              setPath("");
              setDirty(false);
              setMessage("");
              setError("");
            }}
          >
            {t("ssh.new")}
          </Button>
          {profiles.map((profile) => (
            <button
              type="button"
              key={profile.id}
              aria-pressed={selected === profile.id}
              disabled={busy}
              onClick={() => select(profile)}
            >
              <strong>{profile.name}</strong>
              <span>
                {profile.username}@{profile.host}:{profile.port}
              </span>
              <span>
                {profile.status === "reconnecting"
                  ? t("ssh.reconnecting", "正在重新连接")
                  : t(`ssh.${profile.status}`)}
              </span>
            </button>
          ))}
        </aside>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void perform(async () => {
              await save();
              setMessage(t("ssh.saved"));
            });
          }}
        >
          <fieldset disabled={busy}>
            <div className="ssh-config-import">
              <label>
                {t("ssh.configAlias")}
                <input
                  value={alias}
                  onChange={(event) => setAlias(event.target.value)}
                  placeholder="my-server"
                />
              </label>
              <Button
                type="button"
                disabled={!alias.trim()}
                onClick={() => {
                  void perform(async () => {
                    setInput(
                      await workbenchServices().ssh.importConfig(alias.trim()),
                    );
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
            <label>
              {t("ssh.name")}
              <input
                value={input.name}
                maxLength={80}
                onChange={(event) =>
                  updateInput({ ...input, name: event.target.value })
                }
              />
            </label>
            <div className="ssh-address-fields">
              <label>
                {t("ssh.host")}
                <input
                  required
                  value={input.host}
                  maxLength={255}
                  onChange={(event) =>
                    updateInput({ ...input, host: event.target.value })
                  }
                  placeholder="server.example.com"
                />
              </label>
              <label>
                {t("ssh.port")}
                <input
                  required
                  type="number"
                  min={1}
                  max={65535}
                  value={input.port}
                  onChange={(event) =>
                    updateInput({ ...input, port: Number(event.target.value) })
                  }
                />
              </label>
            </div>
            <label>
              {t("ssh.username")}
              <input
                required
                value={input.username}
                maxLength={128}
                autoComplete="off"
                onChange={(event) =>
                  updateInput({ ...input, username: event.target.value })
                }
              />
            </label>
            <label>
              {t("ssh.authentication")}
              <select
                aria-label={t("ssh.authentication")}
                value={input.authMethod}
                onChange={(event) =>
                  updateInput({
                    ...input,
                    authMethod: event.target
                      .value as SshProfileInput["authMethod"],
                    secret: "",
                  })
                }
              >
                <option value="agent">SSH Agent</option>
                <option value="privateKey">{t("ssh.privateKey")}</option>
                <option value="password">{t("ssh.password")}</option>
              </select>
            </label>
            {input.authMethod === "privateKey" && (
              <label>
                {t("ssh.keyPath")}
                <input
                  required
                  value={input.privateKeyPath ?? ""}
                  onChange={(event) =>
                    updateInput({
                      ...input,
                      privateKeyPath: event.target.value,
                    })
                  }
                />
              </label>
            )}
            {input.authMethod !== "agent" && (
              <>
                <label>
                  {input.authMethod === "password"
                    ? t("ssh.password")
                    : t("ssh.passphrase")}
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={input.secret ?? ""}
                    placeholder={
                      profiles.find((item) => item.id === selected)
                        ?.hasSavedSecret
                        ? t("ssh.savedSecret")
                        : ""
                    }
                    onChange={(event) =>
                      updateInput({ ...input, secret: event.target.value })
                    }
                  />
                </label>
                <label className="ssh-save-secret">
                  <input
                    type="checkbox"
                    checked={input.saveSecret ?? false}
                    onChange={(event) =>
                      updateInput({
                        ...input,
                        saveSecret: event.target.checked,
                      })
                    }
                  />
                  {t("ssh.saveSecret")}
                </label>
              </>
            )}
            <label>
              {t("ssh.jumpHost")}
              <input
                value={input.jumpHost ?? ""}
                onChange={(event) =>
                  updateInput({
                    ...input,
                    jumpHost: event.target.value,
                    jumpProfileId: undefined,
                  })
                }
                placeholder="bastion"
              />
            </label>
            <label>
              {t("ssh.jumpConnection", "使用已保存的连接作为跳板")}
              <select
                value={input.jumpProfileId ?? ""}
                onChange={(event) =>
                  updateInput({
                    ...input,
                    jumpProfileId: event.target.value || undefined,
                    jumpHost: undefined,
                  })
                }
              >
                <option value="">
                  {t("ssh.noJumpConnection", "不使用已保存的跳板连接")}
                </option>
                {profiles
                  .filter(
                    (profile) =>
                      profile.id !== selected &&
                      !profile.jumpHost &&
                      !profile.jumpProfileId,
                  )
                  .map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="ssh-save-secret">
              <input
                type="checkbox"
                checked={input.forwardAgent ?? false}
                onChange={(event) =>
                  updateInput({ ...input, forwardAgent: event.target.checked })
                }
              />
              {t("ssh.forwardAgent")}
            </label>
            <div className="ssh-actions">
              <Button type="submit">{t("ssh.save")}</Button>
              <Button
                type="button"
                disabled={!input.host || !input.username}
                onClick={() => {
                  void perform(async () => {
                    await connectProfile(await currentId());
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
                    type="button"
                    onClick={() => {
                      void perform(() =>
                        workbenchServices().ssh.disconnect(selected),
                      );
                    }}
                  >
                    {t("ssh.disconnect")}
                  </Button>
                  <Button
                    type="button"
                    onClick={() => {
                      void perform(async () => {
                        await workbenchServices().ssh.remove(selected);
                        setSelected(undefined);
                        setInput(initial);
                      });
                    }}
                  >
                    {t("ssh.remove")}
                  </Button>
                </>
              )}
            </div>
            <label>
              {t("ssh.directory")}
              <input
                value={path}
                onChange={(event) => setPath(event.target.value)}
                placeholder="/home/me/project"
              />
            </label>
            <p className="ssh-requirement">{t("ssh.requirement")}</p>
            <Button
              type="button"
              disabled={!input.host || !input.username}
              onClick={() => {
                void browse(path || undefined);
              }}
            >
              {t("ssh.browse", "浏览远程目录")}
            </Button>
            {directory && (
              <div className="ssh-directory-browser">
                <Button
                  type="button"
                  disabled={directory.path === "/"}
                  onClick={() => {
                    void browse(
                      directory.path.replace(/\/[^/]+\/?$/, "") || "/",
                    );
                  }}
                >
                  {t("ssh.parentDirectory", "上一级")}
                </Button>
                <span>{directory.path}</span>
                <select
                  size={5}
                  aria-label={t("ssh.directory")}
                  value=""
                  onChange={(event) => {
                    void browse(
                      `${directory.path.replace(/\/$/, "")}/${event.target.value}`,
                    );
                  }}
                >
                  {directory.directories.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </fieldset>
          {connectingId && (
            <Button
              type="button"
              onClick={() => {
                void workbenchServices()
                  .ssh.disconnect(connectingId)
                  .catch((cause) => setError(String(cause)));
              }}
            >
              {t("ssh.cancelConnection", "取消连接")}
            </Button>
          )}
          {(error ||
            profiles.find((profile) => profile.id === selected)?.error) && (
            <p role="alert">
              {error ||
                profiles.find((profile) => profile.id === selected)?.error}
            </p>
          )}
          {message && <p role="status">{message}</p>}
        </form>
      </div>
    </Dialog>
  );
}
