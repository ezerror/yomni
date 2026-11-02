import { applicationPlatform } from "@anypal/plugin-sdk/application";
import { createWorkbenchDomainClients } from "./domain-clients";
import type { AccountSession } from "@anypal/contracts/user-accounts";

let clients: ReturnType<typeof createWorkbenchDomainClients> | undefined;

/** Only the workbench composes these clients; the platform supplies its standard transport. */
export function workbenchServices() {
  return (clients ??= createWorkbenchDomainClients(
    applicationPlatform().services,
  ));
}

export function observeAccountSession(
  listener: (session: AccountSession) => void,
): () => void {
  const controller = new AbortController();
  const events = workbenchServices().userAccounts.changes({
    signal: controller.signal,
  });
  void (async () => {
    try {
      for await (const event of events) listener(event.session);
    } catch (error) {
      if (!controller.signal.aborted)
        console.warn("Account subscription ended", error);
    }
  })();
  return () => {
    controller.abort();
    void events.return?.();
  };
}

/** File selection stays in the frontend; the account owner receives bytes rather than a host path. */
export async function chooseUserAvatar() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/jpeg,image/webp";
  input.hidden = true;
  document.body.append(input);
  const previous = await workbenchServices().userAccounts.snapshot();
  try {
    const file = await new Promise<File | undefined>((resolve) => {
      input.addEventListener("change", () => resolve(input.files?.[0]), {
        once: true,
      });
      input.addEventListener("cancel", () => resolve(undefined), {
        once: true,
      });
      input.click();
    });
    if (!file) return null;
    if (file.size > 5 * 1024 * 1024)
      throw new Error("Choose an avatar image smaller than 5 MB");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const current = await workbenchServices().userAccounts.snapshot();
    if (previous.revision !== current.revision)
      throw new Error("The account changed. Choose the avatar again.");
    return workbenchServices().userAccounts.setAvatar(bytes);
  } finally {
    input.remove();
  }
}

export function observeVendorLogin(
  listener: (
    event: import("@anypal/contracts/model-accounts").VendorLoginEvent,
  ) => void,
): () => void {
  const controller = new AbortController();
  const events = workbenchServices().accounts.loginEvents({
    signal: controller.signal,
  });
  void (async () => {
    try {
      for await (const event of events) listener(event);
    } catch (error) {
      if (!controller.signal.aborted)
        console.warn("Vendor sign-in subscription ended", error);
    }
  })();
  return () => {
    controller.abort();
    void events.return?.();
  };
}

/** UI adapters own the subscriptions they mount, using ordinary service events. */
export function observeServiceEvents<T>(
  open: (signal: AbortSignal) => AsyncIterableIterator<T>,
  listener: (event: T) => void,
): () => void {
  const controller = new AbortController();
  const events = open(controller.signal);
  void (async () => {
    try {
      for await (const event of events)
        if (!controller.signal.aborted) listener(event);
    } catch (error) {
      if (!controller.signal.aborted)
        console.warn("Service subscription ended", error);
    }
  })();
  return () => {
    controller.abort();
    void events.return?.().catch(() => {});
  };
}
export function observePluginChanges(
  listener: (
    change: import("@anypal/contracts/plugin-catalog").PluginCatalogChange,
  ) => void,
): () => void {
  return observeServiceEvents(
    (signal) => workbenchServices().plugins.withScope({ signal }).changes(),
    listener,
  );
}
export function observePublicTasks(listener: () => void): () => void {
  return observeServiceEvents(
    (signal) =>
      workbenchServices().presentation.withScope({ signal }).taskChanges(),
    listener,
  );
}
export function observePublicInteractions(listener: () => void): () => void {
  return observeServiceEvents(
    (signal) =>
      workbenchServices().presentation.withScope({ signal }).changes(),
    listener,
  );
}
export function scopedPlugins(projectId?: string | null, sessionId?: string) {
  const project =
    projectId && projectId !== "recent" && projectId !== "independent"
      ? projectId
      : undefined;
  return workbenchServices().plugins.withScope({
    ...(project ? { projectId: project } : {}),
    ...(sessionId ? { sessionId } : {}),
  });
}

export function scopedCommands(projectId?: string | null, sessionId?: string) {
  const project =
    projectId && projectId !== "recent" && projectId !== "independent"
      ? projectId
      : undefined;
  return workbenchServices().commands({
    ...(project ? { projectId: project } : {}),
    ...(sessionId ? { sessionId } : {}),
  });
}

export function scopedComposer(projectId?: string | null, sessionId?: string) {
  const project =
    projectId && projectId !== "recent" && projectId !== "independent"
      ? projectId
      : undefined;
  return workbenchServices().composer.withScope({
    ...(project ? { projectId: project } : {}),
    ...(sessionId ? { sessionId } : {}),
  });
}
