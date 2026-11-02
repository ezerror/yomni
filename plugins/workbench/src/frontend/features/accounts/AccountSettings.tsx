import { chooseUserAvatar, workbenchServices } from "../../services";
import { useEffect, useState } from "react";
import { Button } from "@anypal/ui/primitives";
import { SettingsPage, SettingsPanel } from "@anypal/ui/settings";
import type { UserAccount, UserRole } from "@anypal/contracts";
import { AccountField, accountError, useAccountLabel } from "./account-ui";
import "./accounts.css";
import { UserAvatar } from "./UserAvatar";

export function AccountSettings() {
  const label = useAccountLabel();
  const [current, setCurrent] = useState<UserAccount | null>(null);
  const [users, setUsers] = useState<readonly UserAccount[]>([]);
  const [selected, setSelected] = useState<UserAccount | null | undefined>();
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<UserRole>("user");
  const [disabled, setDisabled] = useState(false);
  const [password, setPassword] = useState("");
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const refresh = async () => {
    const session = await workbenchServices().userAccounts.session();
    setCurrent(session.user);
    setUsers(
      session.user?.role === "admin"
        ? await workbenchServices().userAccounts.list()
        : [],
    );
  };
  useEffect(() => {
    void refresh().catch((error) => setError(accountError(error)));
  }, []);
  const run = async (operation: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await operation();
      await refresh();
      setMessage(label("已保存", "Saved"));
    } catch (error) {
      setError(accountError(error));
    } finally {
      setBusy(false);
      setPassword("");
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
    }
  };
  const edit = (user: UserAccount | null) => {
    setSelected(user);
    setUsername(user?.username ?? "");
    setName(user?.displayName ?? "");
    setRole(user?.role ?? "user");
    setDisabled(user?.disabled ?? false);
    setPassword("");
    setError("");
    setMessage("");
  };
  return (
    <SettingsPage
      className="account-settings"
      title={label("用户账户", "User accounts")}
      description={label(
        "管理此 PAL 实例的登录账户。当前所有账户共用项目、会话和文件。",
        "Manage accounts for this PAL instance. All accounts currently share projects, conversations and files.",
      )}
    >
      {error && (
        <p role="alert" className="account-error">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      <SettingsPanel
        title={label("当前账户", "Current account")}
        actions={
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(() => workbenchServices().userAccounts.logout())
            }
          >
            {label("退出登录", "Sign out")}
          </Button>
        }
      >
        <div className="account-avatar-editor">
          <UserAvatar user={current} />
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void run(() => chooseUserAvatar())}
          >
            {label("编辑头像", "Edit avatar")}
          </Button>
          {current?.avatar && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void run(() => workbenchServices().userAccounts.setAvatar(null))
              }
            >
              {label("恢复默认头像", "Use default avatar")}
            </Button>
          )}
        </div>
        <p>
          {current?.displayName} · {current?.username} ·{" "}
          {current?.role === "admin"
            ? label("管理员", "Administrator")
            : label("普通用户", "User")}
        </p>
      </SettingsPanel>
      <SettingsPanel
        title={label("修改密码", "Change password")}
        description={label(
          "提交后需要重新登录。",
          "Sign in again after submitting the change.",
        )}
      >
        <form
          className="account-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (newPassword !== confirmPassword) {
              setError(label("两次密码不一致", "Passwords do not match"));
              return;
            }
            void run(() =>
              workbenchServices().userAccounts.changePassword(
                oldPassword,
                newPassword,
              ),
            );
          }}
        >
          <fieldset disabled={busy}>
            <AccountField
              label={label("当前密码", "Current password")}
              type="password"
              value={oldPassword}
              onChange={(event) => setOldPassword(event.target.value)}
              autoComplete="current-password"
              required
              maxLength={200}
            />
            <AccountField
              label={label("新密码", "New password")}
              type="password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              autoComplete="new-password"
              required
              minLength={10}
              maxLength={200}
            />
            <AccountField
              label={label("确认新密码", "Confirm new password")}
              type="password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              autoComplete="new-password"
              required
              minLength={10}
              maxLength={200}
            />
            <div className="account-actions">
              <Button type="submit" variant="primary">
                {label(
                  "修改密码并重新登录",
                  "Change password and sign in again",
                )}
              </Button>
            </div>
          </fieldset>
        </form>
      </SettingsPanel>
      {current?.role === "admin" && (
        <>
          <SettingsPanel
            title={label("账户列表", "Accounts")}
            actions={
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => edit(null)}
              >
                {label("创建账户", "Create account")}
              </Button>
            }
          >
            <div className="account-list">
              {users.map((user) => (
                <div className="account-row" key={user.id}>
                  <div>
                    <strong>{user.displayName}</strong>
                    <small>
                      {user.username} ·{" "}
                      {user.role === "admin"
                        ? label("管理员", "Administrator")
                        : label("普通用户", "User")}{" "}
                      ·{" "}
                      {user.disabled
                        ? label("已停用", "Disabled")
                        : label("已启用", "Enabled")}
                    </small>
                  </div>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => edit(user)}
                  >
                    {label("管理", "Manage")} {user.username}
                  </Button>
                </div>
              ))}
            </div>
          </SettingsPanel>
          {selected !== undefined && (
            <SettingsPanel
              title={
                selected
                  ? label("管理账户", "Manage account")
                  : label("创建账户", "Create account")
              }
            >
              <form
                className="account-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(async () => {
                    if (selected)
                      await workbenchServices().userAccounts.update(
                        selected.id,
                        {
                          displayName: name,
                          role,
                          disabled,
                        },
                      );
                    else
                      await workbenchServices().userAccounts.create({
                        username,
                        displayName: name,
                        role,
                        password,
                      });
                    setSelected(undefined);
                  });
                }}
              >
                <fieldset disabled={busy}>
                  <AccountField
                    label={label("用户名", "Username")}
                    value={username}
                    disabled={!!selected}
                    onChange={(event) => setUsername(event.target.value)}
                    required
                    minLength={3}
                    maxLength={64}
                    pattern="[a-zA-Z0-9_.-]+"
                    autoComplete="off"
                  />
                  <AccountField
                    label={label("显示名称", "Display name")}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    required
                    maxLength={80}
                  />
                  <label className="account-field">
                    <span>{label("角色", "Role")}</span>
                    <select
                      value={role}
                      onChange={(event) =>
                        setRole(event.target.value as UserRole)
                      }
                    >
                      <option value="user">{label("普通用户", "User")}</option>
                      <option value="admin">
                        {label("管理员", "Administrator")}
                      </option>
                    </select>
                  </label>
                  {selected ? (
                    <label className="account-checkbox">
                      <input
                        type="checkbox"
                        checked={disabled}
                        disabled={selected.id === current.id}
                        onChange={(event) => setDisabled(event.target.checked)}
                      />
                      {label("停用账户", "Disable account")}
                    </label>
                  ) : (
                    <AccountField
                      label={label("初始密码", "Initial password")}
                      type="password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      required
                      minLength={10}
                      maxLength={200}
                      autoComplete="new-password"
                    />
                  )}
                  <div className="account-actions">
                    <Button variant="primary" type="submit">
                      {label("保存账户", "Save account")}
                    </Button>
                    <Button
                      variant="outline"
                      type="button"
                      onClick={() => {
                        setSelected(undefined);
                        setPassword("");
                      }}
                    >
                      {label("取消", "Cancel")}
                    </Button>
                  </div>
                </fieldset>
              </form>
              {selected && (
                <form
                  className="account-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void run(() =>
                      workbenchServices().userAccounts.resetPassword(
                        selected.id,
                        password,
                      ),
                    );
                  }}
                >
                  <fieldset disabled={busy}>
                    <AccountField
                      label={label("重置密码", "Reset password")}
                      type="password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      required
                      minLength={10}
                      maxLength={200}
                      autoComplete="new-password"
                    />
                    <Button variant="outline" type="submit">
                      {label(
                        "保存新密码并解除登录锁定",
                        "Reset password and unlock sign-in",
                      )}
                    </Button>
                  </fieldset>
                </form>
              )}
            </SettingsPanel>
          )}
        </>
      )}
    </SettingsPage>
  );
}
