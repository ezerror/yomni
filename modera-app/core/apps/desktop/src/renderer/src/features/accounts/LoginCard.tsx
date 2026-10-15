import { useId, useState, type InputHTMLAttributes } from "react";
import { ModeraLogo } from "@modera/ui";
import { ArrowLeft, Eye, EyeOff, X } from "@modera/ui/icons";
import type { AccountSession } from "@modera/contracts";
import { AccountField, accountError, useAccountLabel } from "./account-ui";
import illustration from "./assets/login-celestial-archive.webp";

function PasswordField({
  label,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const text = useAccountLabel();
  return (
    <div className="account-field">
      <label htmlFor={id}>{label}</label>
      <div className="account-password-input">
        <input {...props} id={id} type={visible ? "text" : "password"} />
        <button
          type="button"
          className="account-password-toggle"
          aria-label={
            visible
              ? text(`隐藏${label}`, `Hide ${label.toLowerCase()}`)
              : text(`显示${label}`, `Show ${label.toLowerCase()}`)
          }
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        >
          {visible ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
      </div>
    </div>
  );
}

export function LoginCard({
  session,
  loadError,
  onAuthenticated,
}: {
  session: AccountSession | undefined;
  loadError: string;
  onAuthenticated: (session: AccountSession) => void;
}) {
  const text = useAccountLabel();
  const [step, setStep] = useState(1);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const setup = !!session?.setupRequired;
  const credentials = !setup || step === 2;
  const waiting = busy || !!session?.user;
  const title = setup
    ? step === 1
      ? text("创建你的账户", "Create your account")
      : text("设置密码", "Set a password")
    : text("欢迎回来", "Welcome back");
  const submit = async () => {
    if (!session || waiting) return;
    setError("");
    if (setup && step === 1) {
      setStep(2);
      return;
    }
    if (setup && password !== confirmation) {
      setError(text("两次密码不一致", "Passwords do not match"));
      return;
    }
    setBusy(true);
    try {
      const next = setup
        ? await window.modera.userAccounts.setup({
            username,
            displayName: displayName.trim() || username,
            password,
          })
        : await window.modera.userAccounts.login(username, password);
      onAuthenticated(next);
    } catch (cause) {
      setError(accountError(cause));
    } finally {
      setBusy(false);
      setPassword("");
      setConfirmation("");
    }
  };
  return (
    <main className="account-login">
      <section
        className="account-login-card"
        aria-labelledby="account-login-title"
      >
        <div className="account-login-drag-region" aria-hidden="true" />
        <button
          type="button"
          className="account-login-close"
          aria-label={text("关闭登录窗口", "Close sign-in window")}
          onClick={() =>
            void window.modera.userAccounts
              .closeLogin()
              .catch((cause) => setError(accountError(cause)))
          }
        >
          <X size={17} />
        </button>
        <div className="account-login-content">
          <div className="account-login-brand">
            <ModeraLogo />
            {setup && (
              <span
                className="account-login-progress"
                aria-label={text(`第 ${step} 步，共 2 步`, `Step ${step} of 2`)}
              >
                {step} / 2
              </span>
            )}
          </div>
          <div className="account-login-heading">
            <h1 id="account-login-title">{title}</h1>
            <p>
              {setup
                ? step === 1
                  ? text(
                      "这是这台 Modera 的第一个管理员账户。",
                      "The first administrator for this Modera.",
                    )
                  : text(
                      "为你的账户设置一个安全密码。",
                      "Choose a secure password for your account.",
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
              {loadError || text("正在读取账户…", "Loading accounts…")}
            </p>
          ) : (
            <form
              key={step}
              className="account-login-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <fieldset disabled={waiting}>
                <div className="account-login-fields">
                  {(!setup || step === 1) && (
                    <AccountField
                      label={text("用户名", "Username")}
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                      autoComplete="username"
                      autoFocus
                      required
                      minLength={3}
                      maxLength={64}
                      pattern="[a-zA-Z0-9_.-]+"
                      spellCheck={false}
                      autoCapitalize="none"
                      title={text(
                        "3–64 个字符，支持字母、数字、点、下划线和短横线",
                        "3–64 letters, digits, dots, underscores or hyphens",
                      )}
                    />
                  )}
                  {setup && step === 1 && (
                    <AccountField
                      label={text(
                        "显示名称（选填）",
                        "Display name (optional)",
                      )}
                      value={displayName}
                      onChange={(event) => setDisplayName(event.target.value)}
                      placeholder={text(
                        "默认使用用户名",
                        "Defaults to your username",
                      )}
                      autoComplete="nickname"
                      maxLength={80}
                    />
                  )}
                  {credentials && (
                    <PasswordField
                      label={text("密码", "Password")}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      autoComplete={setup ? "new-password" : "current-password"}
                      autoFocus={setup}
                      required
                      minLength={setup ? 10 : undefined}
                      maxLength={200}
                      aria-describedby={
                        setup ? "account-password-hint" : undefined
                      }
                    />
                  )}
                  {setup && step === 2 && (
                    <PasswordField
                      label={text("确认密码", "Confirm password")}
                      value={confirmation}
                      onChange={(event) => setConfirmation(event.target.value)}
                      autoComplete="new-password"
                      required
                      minLength={10}
                      maxLength={200}
                    />
                  )}
                </div>
                <div
                  className="account-login-feedback"
                  id="account-password-hint"
                >
                  {error ? (
                    <p role="alert" className="account-error">
                      {error}
                    </p>
                  ) : setup && step === 2 ? (
                    <p>{text("至少 10 个字符", "At least 10 characters")}</p>
                  ) : null}
                </div>
                <div className="account-login-actions">
                  {setup && step === 2 && (
                    <button
                      type="button"
                      className="account-login-back"
                      aria-label={text("返回上一步", "Back to previous step")}
                      onClick={() => {
                        setStep(1);
                        setError("");
                      }}
                    >
                      <ArrowLeft size={16} />
                    </button>
                  )}
                  <button type="submit" className="account-login-submit">
                    {waiting
                      ? text("正在进入…", "Signing in…")
                      : setup
                        ? step === 1
                          ? text("继续", "Continue")
                          : text("创建并进入", "Create and continue")
                        : text("登录", "Sign in")}
                  </button>
                </div>
              </fieldset>
            </form>
          )}
          <details className="account-login-help">
            <summary>{text("关于账户", "About accounts")}</summary>
            <p>
              {text(
                "账户仅用于此 Modera 实例。项目、会话和文件由所有账户共用。",
                "Accounts belong to this Modera instance. Projects, conversations and files are shared by all accounts.",
              )}
            </p>
          </details>
        </div>
        <div className="account-login-illustration" aria-hidden="true">
          <img src={illustration} alt="" draggable={false} />
        </div>
      </section>
    </main>
  );
}
