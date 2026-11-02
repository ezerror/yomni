import {
  createContext,
  useContext,
  useMemo,
  type PropsWithChildren,
} from "react";
import type { FrontendServiceTransport } from "@anypal/contracts/frontend-services";
import { createWorkbenchDomainClients } from "./domain-clients";

const Services = createContext<
  ReturnType<typeof createWorkbenchDomainClients> | undefined
>(undefined);

/** The root frontend receives the generic bridge; its own React tree composes domain clients. */
export function WorkbenchServices({
  transport,
  children,
}: PropsWithChildren<{ transport: FrontendServiceTransport }>) {
  const clients = useMemo(
    () => createWorkbenchDomainClients(transport),
    [transport],
  );
  return <Services.Provider value={clients}>{children}</Services.Provider>;
}

export function useWorkbenchServices() {
  const clients = useContext(Services);
  if (!clients) throw new Error("Workbench services are unavailable");
  return clients;
}
