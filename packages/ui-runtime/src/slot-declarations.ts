import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import { affectsPluginDeclarations, observePluginChanges } from "@yomni/plugin-sdk/application-clients";

type Channel = { listeners: Set<() => void>; stop(): void };
const channels = new WeakMap<ApplicationPlatform, Channel>();

/** Slot membership is declaration-based. View data has its own subscriptions. */
export function observeSlotDeclarations(platform: ApplicationPlatform, listener: () => void) {
  let channel = channels.get(platform);
  if (!channel) {
    const listeners = new Set<() => void>();
    let scheduled = false;
    const stop = observePluginChanges(event => {
      if (!affectsPluginDeclarations(event) || scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        for (const notify of [...listeners]) notify();
      });
    }, platform);
    channel = { listeners, stop };
    channels.set(platform, channel);
  }
  const notify = () => listener();
  channel.listeners.add(notify);
  return () => {
    if (!channel.listeners.delete(notify) || channel.listeners.size) return;
    channels.delete(platform);
    channel.stop();
  };
}
