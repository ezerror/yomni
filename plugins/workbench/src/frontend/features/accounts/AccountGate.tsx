import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { AccountSession } from "@anypal/contracts/user-accounts";
import { useWorkbenchServices } from "../../WorkbenchServices";
import { accountError } from "./account-ui";
import { LoginCard } from "./LoginCard";
import { useTranslation } from "react-i18next";
import { Button } from "@anypal/ui/primitives";
import { DialogNotice } from "@anypal/ui/dialog";
import { WindowTitlebar } from "../../app/WindowTitlebar";
import { DesktopAppearanceProvider } from "../../app/DesktopAppearanceProvider";
import "./accounts.css";

const WorkspaceAccount = createContext("");
const PluginSettingsPage = lazy(() =>
  import("../settings/plugins/PluginSettingsPage").then((module) => ({
    default: module.PluginSettingsPage,
  })),
);
export const useWorkspaceAccount = () => useContext(WorkspaceAccount);

/** The application chooses its own signed-in content; authentication is an ordinary plugin service. */
export function AccountGate({ children }: { children?: ReactNode }) {
  const { userAccounts } = useWorkbenchServices();
  const { t } = useTranslation("core");
  const [session, setSession] = useState<AccountSession>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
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
      .session(scope)
      .then(update)
      .catch((cause) => {
        if (!controller.signal.aborted) setError(accountError(cause));
      });
    return () => {
      controller.abort();
      void changes.return?.();
    };
  }, [userAccounts, attempt]);
  if (!session && error)
    return (
      <>
        <WindowTitlebar />
        <DesktopAppearanceProvider>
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
            </DialogNotice>
            <Suspense fallback={null}>
              <PluginSettingsPage projectId="" />
            </Suspense>
          </main>
        </DesktopAppearanceProvider>
      </>
    );
  if (!session?.user)
    return (
      <LoginCard
        session={session}
        loadError={error}
        onAuthenticated={setSession}
      />
    );
  return (
    <div className="account-workspace" key={session.user.id}>
      <WorkspaceAccount.Provider value={session.user.id}>
        {children}
      </WorkspaceAccount.Provider>
    </div>
  );
}
