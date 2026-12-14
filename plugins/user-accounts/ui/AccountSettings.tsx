import { YomniLogo } from "@yomni/ui/yomni-logo";
import { SettingsPreview } from "@yomni/ui/settings";
import {
  useApplicationServices,
  observeAccountSession,
} from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import type { UserAccount } from "@yomni/contracts/user-accounts";
import { useEffect, useRef, useState } from "react";
import { Button, IconButton, Input } from "@yomni/ui/primitives";
import {
  Camera,
  Check,
  KeyRound,
  LogOut,
  Pencil,
  UserRound,
  X,
} from "@yomni/ui/icons";
import { Menu, type MenuItem } from "@yomni/ui/menu";
import { Tooltip } from "@yomni/ui/tooltip";
import { chooseUserAvatar } from "./avatar-selection";
import { useAccountError, useAccountText } from "./account-ui";
import { UserAvatar } from "./UserAvatar";
import { PasswordDialog } from "./PasswordDialog";
import { setSkipSignIn, useSkipSignIn } from "./local-workspace";
import "./accounts.css";

type AccountPanelProps = {
  api: { command: { execute(id: string, input: unknown): Promise<unknown> } };
};

export function AccountSettings({ api }: AccountPanelProps) {
  const platform = useApplicationPlatform();
  const { userAccounts } = useApplicationServices();
  const text = useAccountText();
  const skipSignIn = useSkipSignIn();
  const accountError = useAccountError();
  const [current, setCurrent] = useState<UserAccount | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (skipSignIn) return;
    let alive = true;
    let observed = false;
    const stop = observeAccountSession((session) => {
      if (!alive) return;
      observed = true;
      setCurrent(session.user);
      setUnavailable(false);
    }, platform);
    void userAccounts
      .session()
      .then((session) => {
        if (alive && !observed) setCurrent(session.user);
      })
      .catch(() => {
        if (alive && !observed) setUnavailable(true);
      });
    return () => {
      alive = false;
      stop();
    };
  }, [userAccounts, platform, attempt, skipSignIn]);

  return (
    <SettingsPreview
      wave
      className="account-settings atlas-profile"
      aria-label={text("account")}
    >
      {skipSignIn ? (
        <>
          <UserAvatar user={null} />
          <strong className="account-profile-name">{text("guest")}</strong>
          <Button variant="outline" onClick={() => setSkipSignIn(false)}>
            {text("signIn")}
          </Button>
        </>
      ) : current ? (
        <ProfileCard key={current.id} user={current} api={api} />
      ) : unavailable ? (
        <>
          <span role="alert">{accountError("account.failed")}</span>
          <Button
            variant="outline"
            onClick={() => {
              setUnavailable(false);
              setAttempt((value) => value + 1);
            }}
          >
            {text("retry")}
          </Button>
        </>
      ) : (
        <span
          role="status"
          className="account-profile-placeholder"
          aria-label={text("account")}
        />
      )}
    </SettingsPreview>
  );
}

function ProfileCard({ user, api }: AccountPanelProps & { user: UserAccount }) {
  const platform = useApplicationPlatform();
  const { userAccounts } = useApplicationServices();
  const text = useAccountText();
  const accountError = useAccountError();
  const [draft, setDraft] = useState<string | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const edit = useRef<HTMLButtonElement>(null);
  const nameForm = useRef<HTMLFormElement>(null);
  const editing = draft !== null;
  const canSave = !!draft?.trim() && draft.trim() !== user.displayName;
  const notify = (message: string) => {
    void api.command
      .execute("yomni.toast.show", { level: "success", text: message })
      .catch(() => {
        /* A missing optional presenter must not invalidate a save. */
      });
  };
  async function run(action: () => Promise<unknown>) {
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
  function stopEditing() {
    setDraft(null);
    setError("");
    requestAnimationFrame(() => edit.current?.focus({ preventScroll: true }));
  }
  useEffect(() => {
    if (!editing) return;
    // The containing settings dialog handles Escape during document capture.
    const cancelNameEdit = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        !nameForm.current ||
        !event.composedPath().includes(nameForm.current)
      )
        return;
      event.stopPropagation();
      if (event.isComposing) return;
      event.preventDefault();
      if (!busy) stopEditing();
    };
    window.addEventListener("keydown", cancelNameEdit, true);
    return () => window.removeEventListener("keydown", cancelNameEdit, true);
  }, [editing, busy]);

  const actions: MenuItem[] = [
    {
      label: text("changePassword"),
      icon: KeyRound,
      onSelect: () => {
        setError("");
        setPasswordOpen(true);
      },
    },
    ...(user.avatar
      ? [
          {
            label: text("defaultAvatar"),
            icon: UserRound,
            onSelect: () => void run(() => userAccounts.setAvatar(null)),
          },
        ]
      : []),
    {
      label: text("signOut"),
      icon: LogOut,
      separatorBefore: true,
      onSelect: () => void run(() => userAccounts.logout()),
    },
  ];
  return (
    <>
      <Tooltip content={text("editAvatar")}>
        <Button
          variant="quiet"
          className="account-avatar-editor"
          aria-label={text("editAvatar")}
          disabled={busy || editing}
          onClick={() => void run(() => chooseUserAvatar(platform))}
        >
          {user.avatar ? (
            <UserAvatar user={user} />
          ) : (
            <YomniLogo width={48} height={48} />
          )}
          <span className="account-avatar-overlay">
            <Camera size={17} />
          </span>
        </Button>
      </Tooltip>
      <div className="account-profile-info">
        {editing ? (
          <form
            className="account-name-form"
            ref={nameForm}
            onSubmit={(event) => {
              event.preventDefault();
              if (!canSave) return;
              void run(async () => {
                await userAccounts.updateProfile(draft.trim());
                stopEditing();
                notify(text("saved"));
              });
            }}
          >
            <Input
              autoFocus
              hideLabel
              label={text("displayName")}
              autoComplete="nickname"
              value={draft}
              onChange={setDraft}
              required
              maxLength={80}
              disabled={busy}
            />
            <IconButton
              type="submit"
              size="icon"
              variant="quiet"
              aria-label={text("save")}
              title={text("save")}
              disabled={!canSave || busy}
            >
              <Check size={15} />
            </IconButton>
            <IconButton
              size="icon"
              variant="quiet"
              aria-label={text("cancel")}
              title={text("cancel")}
              onClick={stopEditing}
              disabled={busy}
            >
              <X size={15} />
            </IconButton>
          </form>
        ) : (
          <Tooltip content={text("editName")}>
            <Button
              ref={edit}
              variant="quiet"
              className="account-profile-edit"
              aria-label={text("editName")}
              disabled={busy}
              onClick={() => {
                setError("");
                setDraft(user.displayName);
              }}
            >
              <strong className="account-profile-name">
                {user.displayName || text("account")}
              </strong>
              <Pencil size={14} />
            </Button>
          </Tooltip>
        )}
        <span className="account-profile-email">{user.email}</span>
      </div>
      {!editing && (
        <Menu
          className="account-profile-menu"
          size="compact"
          label={text("accountActions")}
          disabled={busy}
          items={actions}
        />
      )}
      {error && (
        <span className="account-profile-error" role="alert">
          {error}
        </span>
      )}
      {passwordOpen && (
        <PasswordDialog
          email={user.email}
          onClose={() => setPasswordOpen(false)}
          onSaved={() => {
            setPasswordOpen(false);
            notify(text("passwordSaved"));
          }}
        />
      )}
    </>
  );
}
