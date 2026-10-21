import { expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({ spawn: vi.fn(), remote: vi.fn() }));
vi.mock("node-pty", () => ({ spawn: native.spawn }));
vi.mock("@modera/plugin-sdk/workspace-transport", () => ({
  remoteTransport: () => ({ pty: native.remote }),
}));
import { TerminalService } from "../apps/desktop/src/main/terminal/terminal-service";

function fixture() {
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
    async () => "root-a",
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
function legacyFixture(path: () => Promise<string>) {
  let close!: (surface: any) => void;
  let destroyed = false;
  const sender = { isDestroyed: () => destroyed, send: vi.fn() };
  const surface = {
    slot: "pal.ui.panel",
    owner: "legacy.terminal",
    projectId: "a",
    workspacePath: "ssh://test/a",
    request: { id: "legacy.panel", sessionId: "session-a" },
    view: { webContents: sender },
  };
  const process = {
    pid: 123,
    kill: vi.fn(),
    onData: vi.fn(),
    onExit: vi.fn(),
  };
  native.spawn.mockReturnValue(process);
  native.remote.mockResolvedValue(process);
  const service = new TerminalService(
    {
      attach(observer: any) {
        close = observer.close;
      },
      nativeGuest() {
        if (destroyed) throw new Error("Surface closed");
        return surface;
      },
    } as never,
    {
      config: { read: () => ({ values: { integratedShell: "sh" } }) },
      bindTerminal() {
        throw new Error("Legacy panel without plugin port");
      },
    } as never,
    path,
  );
  return {
    service,
    sender,
    process,
    close() {
      destroyed = true;
      close(surface);
    },
  };
}
it("legacy create stops before spawn if the surface closed during directory lookup", async () => {
  const gate = deferred<string>();
  const f = legacyFixture(() => gate.promise);
  native.spawn.mockClear();
  native.remote.mockClear();
  const creating = f.service.create(f.sender as never, 80, 24);
  const rejected = expect(creating).rejects.toThrow(/closed/);
  f.close();
  gate.resolve("ssh://test/a");
  await rejected;
  expect(native.spawn).not.toHaveBeenCalled();
  expect(native.remote).not.toHaveBeenCalled();
  f.service.dispose();
});
it.each(["close", "dispose"])(
  "late legacy remote PTY is killed on %s and never registered",
  async (action) => {
    const gate = deferred<any>(),
      entered = deferred<void>();
    const f = legacyFixture(async () => "ssh://test/a");
    native.remote.mockImplementationOnce(() => {
      entered.resolve();
      return gate.promise;
    });
    const creating = f.service.create(f.sender as never, 80, 24);
    const rejected = expect(creating).rejects.toThrow(/closed/);
    await entered.promise;
    if (action === "close") f.close();
    else f.service.dispose();
    gate.resolve(f.process);
    await rejected;
    expect(f.process.kill).toHaveBeenCalledOnce();
    expect(f.process.onData).not.toHaveBeenCalled();
    f.service.dispose();
    expect(f.process.kill).toHaveBeenCalledOnce();
  },
);
it("legacy creation reserves a surface until startup completes", async () => {
  const gate = deferred<string>();
  const f = legacyFixture(() => gate.promise);
  const first = f.service.create(f.sender as never, 80, 24);
  await expect(f.service.create(f.sender as never, 80, 24)).rejects.toThrow(
    /starting/,
  );
  gate.resolve("ssh://test/a");
  await first;
  await expect(f.service.create(f.sender as never, 80, 24)).rejects.toThrow(
    /running/,
  );
  f.close();
  expect(f.process.kill).toHaveBeenCalledOnce();
  f.service.dispose();
});
