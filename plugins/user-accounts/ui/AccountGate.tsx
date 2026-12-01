import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { AccountSession } from "@yomni/contracts/user-accounts";
import { useApplicationServices as useWorkbenchServices } from "@yomni/plugin-sdk/application-clients";
import { useAccountError, useAccountText } from "./account-ui";
import { setSkipSignIn, useSkipSignIn } from "./local-workspace";
import { LoginCard } from "./LoginCard";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { ApplicationContribution } from "@yomni/ui-runtime";

import "./accounts.css";

const WorkspaceAccount = createContext("");
export const useWorkspaceAccount = () => useContext(WorkspaceAccount);

/** The application chooses its own signed-in content; authentication is an ordinary plugin service. */
export function AccountGate({
  children,
  onAccountChange,
}: {
  children?: ReactNode;
  onAccountChange?: ((accountKey: string) => void) | undefined;
}) {
  const { userAccounts } = useWorkbenchServices();
  const accountError = useAccountError();
  const text = useAccountText();
  const skipSignIn = useSkipSignIn();
  const { t } = useTranslation("core");
  const [session, setSession] = useState<AccountSession>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const accountKey = session?.user?.id ?? "";
  const accountReady = session !== undefined;
  useEffect(() => {
    if (accountKey && skipSignIn) setSkipSignIn(false);
  }, [accountKey, skipSignIn]);
  useEffect(() => {
    if (accountReady) onAccountChange?.(accountKey);
  }, [accountKey, accountReady, onAccountChange]);
  useEffect(() => {
    const controller = new AbortController();
    const scope = { signal: controller.signal };
    const changes = userAccounts.changes(scope);
    const update = (session: AccountSession) => {
      if (controller.signal.aborted) return;
      setSession(session);
      setError("");
    };
    void (async () => {
      try {
        for await (const changed of changes) update(changed.session);
      } catch (cause) {
        if (!controller.signal.aborted) setError(accountError(cause));
      }
    })();
    void userAccounts
      .snapshot(scope)
      .then((snapshot) => update(snapshot.session))
      .catch((cause) => {
        if (!controller.signal.aborted) setError(accountError(cause));
      });
    return () => {
      controller.abort();
      void changes.return?.();
    };
  }, [userAccounts, attempt]);
  if (!session && error && !skipSignIn)
    return (
      <>
        <main className="application-plugin-workspace">
          <DialogNotice tone="warning">
            {t("account.providerUnavailable")}
            <Button
              onClick={() => {
                setError("");
                retry((value) => value + 1);
              }}
            >
              {t("account.retry")}
            </Button>
            <Button variant="quiet" onClick={() => setSkipSignIn(true)}>
              {text("skipSignIn")}
            </Button>
          </DialogNotice>
          <ApplicationContribution
            slot="yomni.user-accounts.plugin-manager"
            context={{}}
            ownerProps={{ projectId: "" }}
          />
        </main>
      </>
    );
  if (!skipSignIn && !session) return null;
  if (!skipSignIn && !session?.user)
    return (
      <LoginCard
        session={session}
        loadError={error}
        onSkip={() => setSkipSignIn(true)}
        onAuthenticated={setSession}
      />
    );
  return (
    <div className="account-workspace" key={accountKey}>
      <WorkspaceAccount.Provider value={accountKey}>
        {children}
      </WorkspaceAccount.Provider>
    </div>
  );
}

export default AccountGate;
