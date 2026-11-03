import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";

import { useApplicationServices as useWorkbenchServices } from "@anypal/plugin-sdk/application-clients";
import { useId, useState } from "react";
import { PalLogo } from "@anypal/ui/pal-logo";
import { X } from "@anypal/ui/icons";
import type { AccountSession } from "@anypal/contracts";
import { accountError, useAccountLabel } from "./account-ui";
import { LoginField } from "./LoginField";
import {
  validateLogin,
  type LoginFieldName,
  type LoginIssue,
  type LoginValues,
} from "./login-validation";
import illustration from "./assets/login-quiet-forest.webp";

export function LoginCard({
  session,
  loadError,
  onAuthenticated,
}: {
  session: AccountSession | undefined;
  loadError: string;
  onAuthenticated: (session: AccountSession) => void;
}) {
  const platform = useApplicationPlatform();
  const { userAccounts } = useWorkbenchServices();
  const text = useAccountLabel();
  const id = useId();
  const [values, setValues] = useState<LoginValues>({
    username: "",
    displayName: "",
    password: "",
    confirmation: "",
  });
  const [touched, setTouched] = useState<
    Partial<Record<LoginFieldName, boolean>>
  >({});
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const setup = !!session?.setupRequired;
  const waiting = busy || !!session?.user;
  const issues = validateLogin(values, setup);
  const messages: Record<LoginIssue, string> = {
    usernameRequired: text("请输入用户名", "Enter a username"),
    usernameLength: text("用户名需要 3 到 64 个字符", "Use 3 to 64 characters"),
    usernameFormat: text(
      "仅支持字母、数字和 . _ -",
      "Use letters, digits or . _ -",
    ),
    displayNameLength: text(
      "显示名称不能超过 80 个字符",
      "Use no more than 80 characters",
    ),
    passwordRequired: text("请输入密码", "Enter a password"),
    passwordLength: text(
      "密码至少需要 10 个字符",
      "Use at least 10 characters",
    ),
    passwordTooLong: text(
      "密码不能超过 200 个字符",
      "Use no more than 200 characters",
    ),
    confirmationRequired: text("请再次输入密码", "Enter your password again"),
    passwordMismatch: text(
      "两次输入的密码不一致",
      "The passwords do not match",
    ),
  };
  const field = (name: LoginFieldName) => ({
    id: `${id}-${name}`,
    name,
    value: values[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const value = event.target.value;
      setValues((previous) => ({ ...previous, [name]: value }));
      setError("");
    },
    onBlur: () => setTouched((previous) => ({ ...previous, [name]: true })),
    error:
      (submitted || touched[name]) && issues[name]
        ? messages[issues[name]!]
        : undefined,
  });
  const submit = async () => {
    if (!session || waiting) return;
    setSubmitted(true);
    setError("");
    const firstInvalid = (Object.keys(issues) as LoginFieldName[])[0];
    if (firstInvalid) {
      requestAnimationFrame(() =>
        document.getElementById(`${id}-${firstInvalid}`)?.focus(),
      );
      return;
    }
    setBusy(true);
    try {
      const next = setup
        ? await userAccounts.setup({
            username: values.username.trim(),
            displayName: values.displayName.trim() || values.username.trim(),
            password: values.password,
          })
        : await userAccounts.login(values.username.trim(), values.password);
      setValues((previous) => ({
        ...previous,
        password: "",
        confirmation: "",
      }));
      onAuthenticated(next);
    } catch (cause) {
      setError(accountError(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="account-login">
      <section
        className={`account-login-card${setup ? " account-login-card-setup" : ""}`}
        aria-labelledby="account-login-title"
      >
        <div className="account-login-drag-region" aria-hidden="true" />
        <button
          type="button"
          className="account-login-close"
          aria-label={text("关闭登录窗口", "Close sign-in window")}
          onClick={() =>
            void platform.window
              .close()
              .catch((cause) => setError(accountError(cause)))
          }
        >
          <X size={15} />
        </button>
        <div className="account-login-content">
          <div className="account-login-brand">
            <PalLogo />
          </div>
          <div className="account-login-heading">
            <h1 id="account-login-title">
              {setup
                ? text("创建管理员", "Create administrator")
                : text("欢迎回来", "Welcome back")}
            </h1>
            <p>
              {setup
                ? text(
                    "设置这台 PAL 的第一个账户。",
                    "Set up the first account for this PAL.",
                  )
                : text(
                    "登录，继续你的工作。",
                    "Sign in and pick up where you left off.",
                  )}
            </p>
          </div>
          {!session ? (
            <p
              role={loadError ? "alert" : "status"}
              className={loadError ? "account-error" : ""}
            >
              {loadError}
            </p>
          ) : (
            <form
              className="account-login-form"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <fieldset disabled={waiting}>
                <div className="account-login-fields">
                  <LoginField
                    {...field("username")}
                    label={text("用户名", "Username")}
                    autoComplete="username"
                    autoFocus
                    required
                    minLength={3}
                    maxLength={64}
                    pattern="[a-zA-Z0-9_.-]+"
                    spellCheck={false}
                    autoCapitalize="none"
                    hint={
                      setup
                        ? text(
                            "3–64 位字母、数字或 . _ -",
                            "3–64 letters, digits or . _ -",
                          )
                        : undefined
                    }
                  />
                  {setup && (
                    <LoginField
                      {...field("displayName")}
                      label={text(
                        "显示名称（选填）",
                        "Display name (optional)",
                      )}
                      placeholder={text(
                        "默认使用用户名",
                        "Defaults to your username",
                      )}
                      autoComplete="nickname"
                      maxLength={80}
                    />
                  )}
                  <LoginField
                    {...field("password")}
                    label={text("密码", "Password")}
                    password
                    required
                    autoComplete={setup ? "new-password" : "current-password"}
                    minLength={setup ? 10 : undefined}
                    maxLength={200}
                    hint={
                      setup
                        ? text("至少 10 个字符", "At least 10 characters")
                        : undefined
                    }
                  />
                  {setup && (
                    <LoginField
                      {...field("confirmation")}
                      label={text("确认密码", "Confirm password")}
                      password
                      required
                      autoComplete="new-password"
                      maxLength={200}
                    />
                  )}
                </div>
                <div className="account-login-feedback">
                  {error && (
                    <p role="alert" className="account-error">
                      {error}
                    </p>
                  )}
                </div>
                <button type="submit" className="account-login-submit">
                  {waiting
                    ? text("正在进入…", "Signing in…")
                    : setup
                      ? text("创建并进入", "Create and continue")
                      : text("登录", "Sign in")}
                </button>
              </fieldset>
            </form>
          )}
          <details className="account-login-help">
            <summary>{text("关于账户", "About accounts")}</summary>
            <p>
              {text(
                "账户仅用于此 PAL 实例。项目、会话和文件由所有账户共用。",
                "Accounts belong to this PAL instance. Projects, conversations and files are shared by all accounts.",
              )}
            </p>
          </details>
        </div>
        {!setup && (
          <div className="account-login-illustration" aria-hidden="true">
            <img src={illustration} alt="" draggable={false} />
          </div>
        )}
      </section>
    </main>
  );
}
