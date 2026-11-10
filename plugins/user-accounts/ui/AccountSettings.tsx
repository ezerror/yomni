import {
  useApplicationServices,
  observeAccountSession,
} from "@anypal/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { chooseUserAvatar } from "./avatar-selection";
import { useEffect, useState } from "react";
import { Button } from "@anypal/ui/primitives";
import { SettingsPage, SettingsPanel } from "@anypal/ui/settings";
import type { UserAccount } from "@anypal/contracts/user-accounts";
import { AccountField, useAccountError, useAccountText } from "./account-ui";
import { UserAvatar } from "./UserAvatar";
import "./accounts.css";

export function AccountSettings() {
  const platform = useApplicationPlatform();
  const { userAccounts } = useApplicationServices();
  const text = useAccountText();
  const accountError = useAccountError();
  const [current, setCurrent] = useState<UserAccount | null>(null);
  const [name, setName] = useState("");
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [code, setCode] = useState("");
  const [reset, setReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    const update = (user: UserAccount | null) => {
      if (alive) {
        setCurrent(user);
        setName(user?.displayName ?? "");
      }
    };
    const stop = observeAccountSession(
      (session) => update(session.user),
      platform,
    );
    void userAccounts
      .session()
      .then((session) => update(session.user))
      .catch((cause) => {
        if (alive) setError(accountError(cause));
      });
    return () => {
      alive = false;
      stop();
    };
  }, [userAccounts, platform]);
  const run = async (operation: () => Promise<unknown>, sent = false) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await operation();
      setMessage(text(sent ? "codeSent" : "saved"));
    } catch (cause) {
      setError(accountError(cause));
    } finally {
      setBusy(false);
      setOldPassword("");
      setNewPassword("");
      setConfirmation("");
    }
  };
  return (
    <SettingsPage title={text("account")} className="account-settings">
      <SettingsPanel
        title={text("profile")}
        actions={
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void run(() => userAccounts.logout())}
          >
            {text("signOut")}
          </Button>
        }
      >
        <div className="account-avatar-editor">
          <UserAvatar user={current} />
          <Button
            variant="outline"
            disabled={busy || !current}
            onClick={() => void run(() => chooseUserAvatar(platform))}
          >
            {text("editAvatar")}
          </Button>
          {current?.avatar && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void run(() => userAccounts.setAvatar(null))}
            >
              {text("defaultAvatar")}
            </Button>
          )}
        </div>
        <form
          className="account-form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => userAccounts.updateProfile(name.trim()));
          }}
        >
          <fieldset disabled={busy || !current}>
            <AccountField
              label={text("email")}
              type="email"
              value={current?.email ?? ""}
              readOnly
              autoComplete="email"
            />
            <AccountField
              label={text("displayName")}
              value={name}
              onChange={(value) => setName(value)}
              required
              maxLength={80}
              autoComplete="nickname"
            />
            <div className="account-actions">
              <Button type="submit" variant="outline">
                {text("save")}
              </Button>
            </div>
          </fieldset>
        </form>
      </SettingsPanel>
      <SettingsPanel title={text("password")}>
        <form
          className="account-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (newPassword !== confirmation) {
              setError(text("passwordMismatch"));
              return;
            }
            void run(async () => {
              if (reset) {
                await userAccounts.completePasswordReset(
                  current!.email,
                  code.trim(),
                  newPassword,
                );
                setReset(false);
                setCode("");
              } else
                await userAccounts.changePassword(oldPassword, newPassword);
            });
          }}
        >
          <fieldset disabled={busy || !current}>
            {reset ? (
              <AccountField
                label={text("verificationCode")}
                value={code}
                onChange={(value) => setCode(value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                pattern="[0-9]{6,10}"
                maxLength={10}
              />
            ) : (
              <AccountField
                label={text("currentPassword")}
                type="password"
                value={oldPassword}
                onChange={(value) => setOldPassword(value)}
                required
                maxLength={200}
                autoComplete="current-password"
              />
            )}
            <AccountField
              label={text("newPassword")}
              type="password"
              value={newPassword}
              onChange={(value) => setNewPassword(value)}
              required
              minLength={10}
              maxLength={200}
              autoComplete="new-password"
            />
            <AccountField
              label={text("confirmPassword")}
              type="password"
              value={confirmation}
              onChange={(value) => setConfirmation(value)}
              required
              minLength={10}
              maxLength={200}
              autoComplete="new-password"
            />
            <div className="account-actions">
              <Button
                variant="quiet"
                onClick={() =>
                  void run(async () => {
                    await userAccounts.requestPasswordReset(current!.email);
                    setReset(true);
                  }, true)
                }
              >
                {text(reset ? "resendCode" : "forgotPassword")}
              </Button>
              <Button type="submit" variant="outline">
                {text("savePassword")}
              </Button>
            </div>
          </fieldset>
        </form>
      </SettingsPanel>
      {error && (
        <p className="account-error" role="alert">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </SettingsPage>
  );
}
