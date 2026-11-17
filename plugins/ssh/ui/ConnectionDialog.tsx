import { useEffect, useRef, useState } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type { SshProfile, SshProfileInput } from "@yomni/contracts/ssh";
import type { SshConnectionEditorProps } from "@yomni/contracts/ssh";
import { Check, Download } from "@yomni/ui/icons";
import { Button, Input, Select, Switch } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { useTranslation } from "react-i18next";
import { useRemoteText } from "./text";
import { SettingsDisclosure } from "@yomni/ui/settings";
import "./remote.css";
export function ConnectionDialog({
  open,
  profileId: selected,
  onClose,
  onSaved,
}: SshConnectionEditorProps) {
  const { t } = useTranslation("core"),
    text = useRemoteText();
  const services = useApplicationServices();
  const [profiles, setProfiles] = useState<readonly SshProfile[]>([]);
  const [input, setInput] = useState<SshProfileInput>({
    name: "",
    host: "",
    port: 22,
    username: "",
    authMethod: "agent",
  });
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setReady(false);
    setFailed(false);
    void services.ssh
      .list()
      .then((items) => {
        if (!live) return;
        setProfiles(items);
        const profile = items.find((p) => p.id === selected);
        if (selected && !profile) throw Error("Missing connection");
        if (profile) {
          const { id, status, error, hasSavedSecret, ...values } = profile;
          setInput({ ...values, saveSecret: hasSavedSecret });
        } else
          setInput({
            name: "",
            host: "",
            port: 22,
            username: "",
            authMethod: "agent",
          });
        setReady(true);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [open, selected, services]);
  const perform = async (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await action();
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const valid =
    ready &&
    !!input.host.trim() &&
    !!input.username.trim() &&
    Number.isInteger(input.port) &&
    input.port >= 1 &&
    input.port <= 65535 &&
    (input.authMethod !== "privateKey" || !!input.privateKeyPath?.trim());
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value && !busy) onClose();
      }}
      title={text(selected ? "edit" : "create")}
      size="form"
      className="ssh-connection-dialog"
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            {text("cancel")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!valid || busy}
            onClick={() =>
              void perform(async () => {
                const saved = await services.ssh.save(
                  {
                    ...input,
                    name:
                      input.name.trim() || input.username + "@" + input.host,
                  },
                  selected,
                );
                onSaved(saved.id);
              })
            }
          >
            <Check size={14} aria-hidden />
            {t("ssh.save")}
          </Button>
        </>
      }
    >
      <div className="ssh-connection-form">
        <fieldset disabled={busy || !ready}>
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
                });
              }}
            >
              <Download size={14} aria-hidden />
              {t("ssh.importConfig")}
            </Button>
          </div>
          <Input
            label={t("ssh.name")}
            value={input.name}
            maxLength={80}
            onChange={(name) => setInput({ ...input, name })}
          />
          <div className="ssh-address-fields">
            <Input
              label={t("ssh.host")}
              required
              value={input.host}
              maxLength={255}
              onChange={(host) => setInput({ ...input, host })}
              placeholder="server.example.com"
            />
            <Input
              label={t("ssh.port")}
              required
              type="number"
              min={1}
              max={65535}
              value={input.port}
              onChange={(port) => setInput({ ...input, port: Number(port) })}
            />
          </div>
          <Input
            label={t("ssh.username")}
            required
            value={input.username}
            maxLength={128}
            autoComplete="off"
            onChange={(username) => setInput({ ...input, username })}
          />
          <div className="yomni-field">
            <label>{t("ssh.authentication")}</label>
            <Select
              label={t("ssh.authentication")}
              value={input.authMethod}
              disabled={busy}
              onValueChange={(authMethod) =>
                setInput({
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
                setInput({ ...input, privateKeyPath })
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
                onChange={(secret) => setInput({ ...input, secret })}
              />
              <Switch
                showLabel
                label={t("ssh.saveSecret")}
                checked={input.saveSecret ?? false}
                disabled={busy}
                onCheckedChange={(saveSecret) =>
                  setInput({ ...input, saveSecret })
                }
              />
            </>
          )}
          <SettingsDisclosure title={text("advanced")}>
            <Input
              label={t("ssh.jumpHost")}
              value={input.jumpHost ?? ""}
              onChange={(jumpHost) =>
                setInput({ ...input, jumpHost, jumpProfileId: undefined })
              }
              placeholder="bastion"
            />
            <div className="yomni-field">
              <label>{t("ssh.jumpConnection")}</label>
              <Select
                label={t("ssh.jumpConnection")}
                value={input.jumpProfileId ?? "none"}
                disabled={busy}
                onValueChange={(value) =>
                  setInput({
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
                setInput({ ...input, forwardAgent })
              }
            />
          </SettingsDisclosure>
        </fieldset>
        {failed && (
          <DialogNotice tone="error">{text("saveFailed")}</DialogNotice>
        )}
      </div>
    </Dialog>
  );
}
