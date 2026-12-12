import { useId, useState } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Button } from "@yomni/ui/primitives";
import { useAccountError, useAccountText } from "./account-ui";
import { LoginField } from "./LoginField";

export function PasswordDialog({
  email,
  onClose,
  onSaved,
}: {
  email: string;
  onClose(): void;
  onSaved(): void;
}) {
  const { userAccounts } = useApplicationServices();
  const text = useAccountText();
  const accountError = useAccountError();
  const id = useId();
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reset = code !== null;
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      setError(accountError(cause));
    } finally {
      setBusy(false);
    }
  }
  const requestCode = () =>
    void run(async () => {
      await userAccounts.requestPasswordReset(email);
      setCurrent("");
      setCode("");
    });
  return (
    <Dialog
      open
      size="compact"
      className="account-password-dialog"
      title={text(reset ? "resetPassword" : "changePassword")}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      footerStart={
        <Button variant="quiet" disabled={busy} onClick={requestCode}>
          {text(reset ? "resendCode" : "forgotPassword")}
        </Button>
      }
      footer={
        <>
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            {text("cancel")}
          </Button>
          <Button
            form={id}
            type="submit"
            variant="primary"
            disabled={
              busy || !password || !confirm || !(reset ? code : current)
            }
          >
            {text("savePassword")}
          </Button>
        </>
      }
    >
      <form
        id={id}
        className="account-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (password !== confirm) return setError(text("passwordMismatch"));
          void run(async () => {
            if (reset)
              await userAccounts.completePasswordReset(
                email,
                code.trim(),
                password,
              );
            else await userAccounts.changePassword(current, password);
            onSaved();
          });
        }}
      >
        <fieldset disabled={busy}>
          {reset ? (
            <>
              <span role="status" className="account-code-sent">
                {text("codeSent")}
              </span>
              <LoginField
                id={id + "-code"}
                label={text("verificationCode")}
                value={code}
                onChange={setCode}
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                pattern="[0-9]{6,10}"
                maxLength={10}
              />
            </>
          ) : (
            <LoginField
              id={id + "-current"}
              label={text("currentPassword")}
              password
              value={current}
              onChange={setCurrent}
              required
              maxLength={200}
              autoComplete="current-password"
            />
          )}
          <LoginField
            id={id + "-new"}
            label={text("newPassword")}
            password
            value={password}
            onChange={setPassword}
            required
            minLength={10}
            maxLength={200}
            autoComplete="new-password"
          />
          <LoginField
            id={id + "-confirm"}
            label={text("confirmPassword")}
            password
            value={confirm}
            onChange={setConfirm}
            required
            minLength={10}
            maxLength={200}
            autoComplete="new-password"
          />
          {error && <DialogNotice tone="error">{error}</DialogNotice>}
        </fieldset>
      </form>
    </Dialog>
  );
}
