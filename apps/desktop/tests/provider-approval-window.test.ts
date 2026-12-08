import { expect, it, vi } from "vitest";
import { ProviderDelegationService } from "../src/main/plugins/providers/provider-delegation-service";
import { withNativeWindow } from "../src/main/platform/native-window-context";

const windows = vi.hoisted(() => ({
  focused: undefined as any,
  all: [] as any[],
}));
vi.mock("electron", () => ({
  BrowserWindow: {
    getFocusedWindow: () => windows.focused,
    getAllWindows: () => windows.all,
  },
}));

function fixture() {
  const signal = new AbortController().signal;
  const windowLifetime = new AbortController();
  const caller = { isDestroyed: () => false, isVisible: () => true };
  const menu = { isDestroyed: () => false, isVisible: () => false };
  const other = { isDestroyed: () => false, isVisible: () => true };
  windows.all = [menu, other, caller];
  windows.focused = other;
  const providerApproval = vi.fn(
    async (_window: unknown, _signal: AbortSignal, _input: unknown) => "once",
  );
  const service = new ProviderDelegationService(
    "unused.json",
    {
      accountSignal: signal,
      windowSignal: () => windowLifetime.signal,
      providerApproval,
    } as never,
    (owner) => ({ label: owner, fingerprint: owner }),
    () => {},
  );
  const request = {
    source: "caller",
    sourceHost: false,
    capability: { id: "example.open", version: 1, title: "Open" },
    provider: { id: "viewer.open", owner: "viewer", title: "Viewer" },
    command: { requiredPermissions: [], readOnly: true },
    context: { sessionId: "session", signal },
    request: { locale: "en" },
    input: {},
    active: () => true,
  } as never;
  return { service, request, caller, other, providerApproval, windowLifetime };
}

it("keeps provider consent in the calling window across async plugin service calls", async () => {
  const f = fixture();
  const lease = await withNativeWindow(f.caller as never, async () => {
    await Promise.resolve();
    return f.service.approve(f.request);
  });
  expect(f.providerApproval.mock.calls[0]![0]).toBe(f.caller);
  expect(lease?.active()).toBe(true);
  lease?.release();
});

it("uses a visible window rather than a hidden menu for actions without a calling window", async () => {
  const f = fixture();
  windows.focused = undefined;
  const lease = await f.service.approve(f.request);
  expect(f.providerApproval.mock.calls[0]![0]).toBe(f.other);
  lease?.release();
});

it("retains the calling window lifetime for a host capability that opens without a prompt", async () => {
  const f = fixture();
  const lease = await withNativeWindow(f.caller as never, () =>
    f.service.approve({
      ...(f.request as Parameters<typeof f.service.approve>[0]),
      promptForConsent: false,
    }),
  );
  expect(f.providerApproval).not.toHaveBeenCalled();
  expect(lease?.active()).toBe(true);
  f.windowLifetime.abort();
  expect(lease?.signal.aborted).toBe(true);
  expect(lease?.active()).toBe(false);
  lease?.release();
});
