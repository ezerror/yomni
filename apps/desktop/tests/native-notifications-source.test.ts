import { expect, it } from "vitest";
import { PluginRuntime } from "@yomni/plugin-host";
import { NATIVE_NOTIFICATIONS } from "@yomni/contracts/notifications-entry";
import {
  nativeNotificationsSource,
  NATIVE_NOTIFICATIONS_OWNER,
  type NativeNotificationObject,
} from "../src/main/platform/native-notifications-source";

it("owns native objects per caller and closes them with their real caller and provider lifetimes", async () => {
  const objects: { closed: number; shown: boolean; click(): void }[] = [];
  const source = nativeNotificationsSource({
    supported: () => true,
    create: () => {
      const listeners = new Map<string, (() => void)[]>();
      const value = {
        closed: 0,
        shown: false,
        click: () => {
          for (const callback of listeners.get("click") ?? []) callback();
        },
        on: (event: string, callback: () => void) => {
          listeners.set(event, [...(listeners.get(event) ?? []), callback]);
        },
        show: () => {
          value.shown = true;
        },
        close: () => {
          value.closed++;
          for (const callback of listeners.get("close") ?? []) callback();
        },
      };
      objects.push(value);
      return value satisfies NativeNotificationObject;
    },
  });
  const enabled = new Set([
    NATIVE_NOTIFICATIONS_OWNER,
    "example.a",
    "example.b",
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async () => "unused",
  );
  runtime.add(source);
  for (const id of ["example.a", "example.b"])
    runtime.add({
      manifest: {
        id,
        name: id,
        version: "1",
        apiVersion: 1,
        main: "test",
        permissions: ["yomni.notifications.show"],
        declarations: {},
        consumes: { native: { ...NATIVE_NOTIFICATIONS, autoBind: true } },
      },
      load: async () => ({ activate: async () => ({}) }),
    });
  try {
    await runtime.reconcile(enabled);
    expect(runtime.list().map((row) => row.state)).toEqual([
      "active",
      "active",
      "active",
    ]);
    const a = runtime.serviceHandle("example.a", "native")!,
      b = runtime.serviceHandle("example.b", "native")!;
    expect(await a.call("supported", {})).toBe(true);
    const events = a.subscribe("event");
    const next = events.next();
    await a.call("show", {
      id: "same",
      title: "First",
      body: "Details",
      silent: true,
    });
    await b.call("show", {
      id: "same",
      title: "Second",
      body: "Details",
      silent: false,
    });
    expect(objects.every((object) => object.shown)).toBe(true);
    objects[0]!.click();
    expect((await next).value).toEqual({ id: "same", type: "click" });
    await a.call("close", { id: "same" });
    expect(objects.map((object) => object.closed)).toEqual([1, 0]);
    await a.call("show", {
      id: "pending",
      title: "Pending",
      body: "Details",
      silent: true,
    });
    enabled.delete("example.a");
    await runtime.reconcile(enabled);
    expect(objects[2]!.closed).toBe(1);
    expect(objects[1]!.closed).toBe(0);
    await expect(a.call("supported", {})).rejects.toThrow();
    try {
      await events.return?.();
    } catch {
      /* caller stopped */
    }
    enabled.delete(NATIVE_NOTIFICATIONS_OWNER);
    await runtime.reconcile(enabled);
    expect(objects[1]!.closed).toBe(1);
  } finally {
    await runtime.close();
  }
});
