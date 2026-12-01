import {
  useApplicationServices,
  observeAccountSession,
} from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { chooseUserAvatar } from "./avatar-selection";
import { useEffect, useState, type ComponentProps } from "react";
import { Button, Input } from "@yomni/ui/primitives";
import {
  FormItem,
  SettingsPage,
  SettingsPanel,
  SettingsSurface,
  SettingsFormActions,
} from "@yomni/ui/settings";
import type { UserAccount } from "@yomni/contracts/user-accounts";
import { AccountField, useAccountError, useAccountText } from "./account-ui";
import { UserAvatar } from "./UserAvatar";
import { setSkipSignIn, useSkipSignIn } from "./local-workspace";
import "./accounts.css";

function AccountPreferenceField({
  label,
  ...props
}: ComponentProps<typeof AccountField>) {
  return (
    <FormItem variant="inline" controlWidth="long" label={label}>
      <Input {...props} label={label} hideLabel />
    </FormItem>
  );
}

export function AccountSettings() {
  const platform = useApplicationPlatform();
  const { userAccounts } = useApplicationServices();
  const text = useAccountText();
  const skipSignIn = useSkipSignIn();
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
  if (skipSignIn)
    return (
      <SettingsSurface>
        <SettingsPage title={text("account")} className="account-settings">
          <Button variant="outline" onClick={() => setSkipSignIn(false)}>
            {text("signIn")}
          </Button>
        </SettingsPage>
      </SettingsSurface>
    );
  return (
    <SettingsSurface>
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
              <AccountPreferenceField
                label={text("email")}
                type="email"
                value={current?.email ?? ""}
                readOnly
                autoComplete="email"
              />
              <AccountPreferenceField
                label={text("displayName")}
                value={name}
                onChange={(value) => setName(value)}
                required
                maxLength={80}
                autoComplete="nickname"
              />
              {name.trim() !== (current?.displayName ?? "") && (
                <SettingsFormActions>
                  <Button
                    variant="quiet"
                    onClick={() => setName(current?.displayName ?? "")}
                  >
                    {text("cancel")}
                  </Button>
                  <Button type="submit" variant="primary">
                    {text("save")}
                  </Button>
                </SettingsFormActions>
              )}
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
                <AccountPreferenceField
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
                <AccountPreferenceField
                  label={text("currentPassword")}
                  type="password"
                  value={oldPassword}
                  onChange={(value) => setOldPassword(value)}
                  required
                  maxLength={200}
                  autoComplete="current-password"
                />
              )}
              <AccountPreferenceField
                label={text("newPassword")}
                type="password"
                value={newPassword}
                onChange={(value) => setNewPassword(value)}
                required
                minLength={10}
                maxLength={200}
                autoComplete="new-password"
              />
              <AccountPreferenceField
                label={text("confirmPassword")}
                type="password"
                value={confirmation}
                onChange={(value) => setConfirmation(value)}
                required
                minLength={10}
                maxLength={200}
                autoComplete="new-password"
              />
              <SettingsFormActions>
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
                <Button
                  type="submit"
                  variant="primary"
                  disabled={
                    !newPassword ||
                    !confirmation ||
                    !(reset ? code : oldPassword)
                  }
                >
                  {text("savePassword")}
                </Button>
              </SettingsFormActions>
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
    </SettingsSurface>
  );
}
