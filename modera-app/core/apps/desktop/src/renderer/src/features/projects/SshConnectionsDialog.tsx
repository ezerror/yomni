import { useEffect, useState } from "react";
import { Button, Dialog } from "@modera/ui";
import { useTranslation } from "react-i18next";
import type { SshProfile, SshProfileInput } from "@modera/contracts";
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
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const refresh = async () => setProfiles(await window.modera.ssh.list());
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void window.modera.ssh
        .list()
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
    const profile = await window.modera.ssh.save(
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
              await window.modera.ssh.connect(id, input.secret || undefined);
              await window.modera.ssh.addProject(id, path);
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
              <span>{t(`ssh.${profile.status}`)}</span>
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
                      await window.modera.ssh.importConfig(alias.trim()),
                    );
                    setSelected(undefined);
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
                  updateInput({ ...input, jumpHost: event.target.value })
                }
                placeholder="bastion"
              />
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
                    await window.modera.ssh.connect(
                      await currentId(),
                      input.secret || undefined,
                    );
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
                        window.modera.ssh.disconnect(selected),
                      );
                    }}
                  >
                    {t("ssh.disconnect")}
                  </Button>
                  <Button
                    type="button"
                    onClick={() => {
                      void perform(async () => {
                        await window.modera.ssh.remove(selected);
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
          </fieldset>
          {error && <p role="alert">{error}</p>}
          {message && <p role="status">{message}</p>}
        </form>
      </div>
    </Dialog>
  );
}
