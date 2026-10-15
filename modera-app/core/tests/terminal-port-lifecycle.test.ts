import { expect, it, vi } from "vitest";
vi.mock("node-pty", () => ({}));
import { TerminalService } from "../apps/desktop/src/main/terminal/terminal-service";

function fixture() {
  let closed: (surface: any) => void = () => {};
  const surface = {
    slot: "panel",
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
