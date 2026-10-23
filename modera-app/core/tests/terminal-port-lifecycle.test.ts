import { expect, it, vi } from "vitest";
import { TerminalService } from "../apps/desktop/src/main/terminal/terminal-service";

function fixture(path: () => Promise<string> = async () => "root-a") {
  let closed: (surface: any) => void = () => {};
  const surface = {
    slot: "pal.ui.panel",
    owner: "pal.terminal",
    projectId: "a",
    workspacePath: "root-a",
    request: { id: "pal.terminal.panel", sessionId: "session-a" },
  };
  const port = {
    snapshot: () => ({ id: "pty-a" }),
    subscribe: () => vi.fn(),
    close: vi.fn(),
  };
  const plugins = {
    bindTerminal: vi.fn((_request: unknown, _context: unknown) => port),
  };
  const surfaces = {
    attach: (observer: any) => {
      closed = observer.close;
    },
    nativeGuest: () => surface,
  };
  const service = new TerminalService(
    surfaces as never,
    plugins as never,
    path,
  );
  return { service, surface, port, plugins, close: () => closed(surface) };
}
it("navigation does not close the port, actual surface disposal closes it", async () => {
  const f = fixture();
  await f.service.attach({} as never);
  expect(f.port.close).not.toHaveBeenCalled();
  f.close();
  expect(f.port.close).toHaveBeenCalledOnce();
});
it("closing before frontend attach still releases the plugin's allocated PTY", () => {
  const f = fixture();
  f.close();
  expect(f.port.close).toHaveBeenCalledOnce();
  expect(f.plugins.bindTerminal.mock.calls[0]?.[1]).toMatchObject({
    projectId: "a",
    sessionId: "session-a",
    workspacePath: "root-a",
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
it.each(["close", "dispose"])(
  "late attach cannot bind a PTY after %s",
  async (action) => {
    const gate = deferred<string>();
    const f = fixture(() => gate.promise);
    const attaching = f.service.attach({} as never);
    const rejected = expect(attaching).rejects.toThrow(/closed|changed/);
    if (action === "close") f.close();
    else f.service.dispose();
    const releases = f.plugins.bindTerminal.mock.calls.length;
    gate.resolve("root-a");
    await rejected;
    expect(f.plugins.bindTerminal).toHaveBeenCalledTimes(releases);
  },
);
it("concurrent attach reuses the same plugin port", async () => {
  const gate = deferred<string>();
  const f = fixture(() => gate.promise);
  const first = f.service.attach({} as never);
  const second = f.service.attach({} as never);
  gate.resolve("root-a");
  expect(await first).toEqual(await second);
  expect(f.plugins.bindTerminal).toHaveBeenCalledOnce();
  f.service.dispose();
  expect(f.port.close).toHaveBeenCalledOnce();
});
it("rejects terminal operations against a foreign port id", async () => {
  const f = fixture();
  await f.service.attach({} as never);
  expect(() => f.service.write({} as never, "foreign", "input")).toThrow(
    "unavailable",
  );
  expect(() => f.service.resize({} as never, "foreign", 80, 24)).toThrow(
    "unavailable",
  );
  expect(() => f.service.close({} as never, "foreign")).toThrow("unavailable");
  f.service.dispose();
});
