import { useEffect, useState, type ReactNode } from "react";
import type { AccountSession } from "@modera/contracts";
import { accountError } from "./account-ui";
import { LoginCard } from "./LoginCard";
import "./accounts.css";

export function AccountGate({ children }: { children?: ReactNode }) {
  const [state, setState] = useState<AccountSession>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const update = (next: AccountSession) => {
      if (!active) return;
      setState(next);
      setError("");
    };
    const unsubscribe = window.modera.userAccounts.onChanged(update);
    void window.modera.userAccounts
      .session()
      .then(update)
      .catch((cause) => active && setError(accountError(cause)));
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  if (location.hash === "#account")
    return (
      <LoginCard session={state} loadError={error} onAuthenticated={setState} />
    );
  if (!state?.user) return null;
  return (
    <div className="account-workspace" key={state.user.id}>
      {children}
    </div>
  );
}
