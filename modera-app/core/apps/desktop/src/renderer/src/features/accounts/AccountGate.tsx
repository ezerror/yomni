import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@modera/ui";
import type { AccountSession } from "@modera/contracts";
import { AccountField, accountError, useAccountLabel } from "./account-ui";
import "./accounts.css";

export function AccountGate({ children }: { children: ReactNode }) {
  const label = useAccountLabel();
  const [state, setState] = useState<AccountSession>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  useEffect(() => {
    let active = true;
    const update = (next: AccountSession) => {
      if (!active) return;
      setState(next);
      setPassword("");
      setConfirmation("");
      setError("");
    };
    const unsubscribe = window.modera.userAccounts.onChanged(update);
    void window.modera.userAccounts
      .session()
      .then(update)
      .catch((error) => active && setError(accountError(error)));
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  if (state?.user)
    return (
      <div className="account-workspace" key={state.user.id}>
        {children}
      </div>
    );
  return (
    <main className="account-login">
      <section className="account-login-card">
        <div className="account-wordmark">Modera</div>
        <h1>
          {state?.setupRequired
            ? label("设置管理员账户", "Set up administrator")
            : label("登录 Modera", "Sign in to Modera")}
        </h1>
        <p>
          {state?.setupRequired
            ? label(
                "为这台 Modera 设置第一个管理员。现有项目和会话会保留。",
                "Create the first administrator. Existing projects and conversations are retained.",
              )
            : label(
                "使用此 Modera 实例的账户登录。",
                "Sign in with an account for this Modera instance.",
              )}
        </p>
        {!state ? (
          <p role={error ? "alert" : "status"}>
            {error || label("正在读取账户…", "Loading accounts…")}
          </p>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              if (state.setupRequired && password !== confirmation) {
                setError(label("两次密码不一致", "Passwords do not match"));
                return;
              }
              setBusy(true);
              setError("");
              void (
                state.setupRequired
                  ? window.modera.userAccounts.setup({
                      username,
                      displayName,
                      password,
                    })
                  : window.modera.userAccounts.login(username, password)
              )
                .then(setState)
                .catch((error) => setError(accountError(error)))
                .finally(() => {
                  setBusy(false);
                  setPassword("");
                  setConfirmation("");
                });
            }}
          >
            <fieldset disabled={busy}>
              <AccountField
                label={label("用户名", "Username")}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="username"
                autoFocus
                required
                minLength={3}
                maxLength={64}
                pattern="[a-zA-Z0-9_.-]+"
              />
              {state.setupRequired && (
                <AccountField
                  label={label("显示名称", "Display name")}
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  required
                  maxLength={80}
                />
              )}
              <AccountField
                label={label("密码", "Password")}
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete={
                  state.setupRequired ? "new-password" : "current-password"
                }
                required
                minLength={state.setupRequired ? 10 : undefined}
                maxLength={200}
              />
              {state.setupRequired && (
                <AccountField
                  label={label("确认密码", "Confirm password")}
                  type="password"
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                  autoComplete="new-password"
                  required
                  minLength={10}
                  maxLength={200}
                />
              )}
              {state.setupRequired && (
                <small>
                  {label(
                    "用户名支持字母、数字、点、下划线和短横线；密码至少 10 个字符。",
                    "Use letters, numbers, dots, underscores or hyphens in the username; passwords need at least 10 characters.",
                  )}
                </small>
              )}
              {error && (
                <p className="account-error" role="alert">
                  {error}
                </p>
              )}
              <Button type="submit">
                {busy
                  ? label("请稍候…", "Please wait…")
                  : state.setupRequired
                    ? label("创建管理员并进入", "Create administrator")
                    : label("登录", "Sign in")}
              </Button>
            </fieldset>
          </form>
        )}
        <p className="account-scope-note">
          {label(
            "当前阶段所有账户共用项目、会话和文件。",
            "Accounts currently share projects, conversations and files.",
          )}
        </p>
      </section>
    </main>
  );
}
