import { applicationPlatform } from "@anypal/plugin-sdk/application";
import { createFrontendServiceHandle } from "@anypal/plugin-sdk/frontend-services";
import {
  NotificationsClient,
  type NotificationSnapshot,
  type NotificationPresentation,
} from "@anypal/plugin-sdk/notifications";

export interface NotificationOverlayInput {
  readonly clientId: string;
  readonly locale?: string;
  readonly theme?: {
    readonly mode: "light" | "dark";
    readonly accent: string;
    readonly variables?: Readonly<Record<string, string>>;
  };
}
export type NotificationOverlayState = NotificationPresentation & {
  readonly snapshot: NotificationSnapshot;
};
const platform = applicationPlatform();
const client = new NotificationsClient({
  query: createFrontendServiceHandle(platform.services, "notificationQuery"),
  management: createFrontendServiceHandle(
    platform.services,
    "notificationManagement",
  ),
});
let current: NotificationOverlayInput | undefined;
const accept = (raw: unknown) => {
  const value = raw as NotificationOverlayInput;
  if (!value || typeof value.clientId !== "string" || !value.clientId)
    throw new Error("Reopen this notification view from its window");
  current = value;
  for (const [key, color] of Object.entries(value.theme?.variables ?? {}))
    if (key.startsWith("--"))
      document.documentElement.style.setProperty(key, color);
  return value;
};
const ready = platform.window.input().then(accept);
void ready.catch(() => {});
export const readOverlayInput = () => current;
export function onOverlayInput(
  callback: (value: NotificationOverlayInput) => void,
) {
  let active = true;
  void ready
    .then((value) => {
      if (active) callback(value);
    })
    .catch(() => {});
  const stop = platform.window.onInputChanged((raw) => callback(accept(raw)));
  return () => {
    active = false;
    stop();
  };
}
function listen(
  iterator: AsyncIterableIterator<unknown>,
  callback: (value: unknown) => void,
  controller: AbortController,
) {
  const reading = (async () => {
    try {
      for await (const value of iterator) {
        if (controller.signal.aborted) break;
        callback(value);
      }
    } catch {
      /* page/provider closed */
    }
  })();
  return () => {
    controller.abort();
    void iterator.return?.().catch(() => {});
    void reading;
  };
}
export const notifications = {
  async overlay(): Promise<NotificationOverlayState> {
    const { clientId } = await ready;
    const [state, snapshot] = await Promise.all([
      client.overlay(clientId),
      client.snapshot(),
    ]);
    return { ...state, snapshot };
  },
  async dismiss(id?: string) {
    return client.dismiss((await ready).clientId, id);
  },
  async center(open: boolean) {
    return client.center((await ready).clientId, open);
  },
  async preview(open: boolean) {
    return client.preview((await ready).clientId, open);
  },
  async fitBanner(height: number) {
    return client.fitBanner((await ready).clientId, height);
  },
  async settings() {
    return client.settings((await ready).clientId);
  },
  async change(id: string, operation: "read" | "remove" | "open") {
    await client.change(id, operation, (await ready).clientId);
  },
  action: client.action.bind(client),
  readAll: client.readAll.bind(client),
  clearRead: client.clearRead.bind(client),
  onChanged(callback: () => void) {
    const controller = new AbortController();
    return listen(
      client.changes({ signal: controller.signal }),
      callback,
      controller,
    );
  },
  onOverlay(callback: () => void) {
    const controller = new AbortController();
    return listen(
      client.presentations({ signal: controller.signal }),
      (value) => {
        if ((value as NotificationPresentation).clientId === current?.clientId)
          callback();
      },
      controller,
    );
  },
};
