import { expect, it, vi } from "vitest";
import { createHostPty } from "../src/host-pty";

function fixture(
  initial = { raw: "hello", alive: true, exitCode: null as number | null },
) {
  const output = vi.fn(),
    exit = vi.fn(),
    unsubscribe = vi.fn(),
    close = vi.fn();
  const controller = new AbortController();
  const port = {
    snapshot: vi.fn(() => ({
      id: "pty",
      shell: "shell",
      cwd: ".",
      baseOffset: 0,
      nextCursor: initial.raw.length,
      ...initial,
    })),
    subscribe: vi.fn((data, done) => {
      output.mockImplementation(data);
      exit.mockImplementation(done);
      return unsubscribe;
    }),
    write: vi.fn(),
    resize: vi.fn(),
    close,
  };
  const execute = vi.fn(async () => ({ processId: "pty", pid: 1 }));
  const start = () =>
    createHostPty(
      {
        processPort: () => port,
        command: () => ({ execute }),
        signal: new AbortController().signal,
      } as never,
      { signal: controller.signal } as never,
      {
        executable: "shell",
        cwd: ".",
        args: [],
        cols: 80,
        rows: 24,
      },
    );
  return {
    controller,
    port,
    start,
    unsubscribe,
    close,
    execute,
    send: (data: string, offset?: number) =>
      output({ id: "pty", data, offset }),
    end: (exitCode: number) => exit({ id: "pty", exitCode }),
  };
}

it("orders snapshot, overlap, gap output and exit even before control subscribes", async () => {
  const f = fixture();
  const pty = await f.start();
  f.send("lo world", 3);
  f.send("world", 6);
  const seen: string[] = [];
  pty.onData((data) => seen.push(data));
  f.send("!", 11);
  f.end(17);
  pty.onExit(({ exitCode }) => seen.push("EXIT=" + exitCode));
  f.end(99);
  f.send("late", 12);
  await Promise.resolve();
  expect(seen.join("")).toBe("hello world!EXIT=17");
  expect(f.unsubscribe).toHaveBeenCalledOnce();
});

it("retains a cold exit and final data across an asynchronous listener handoff", async () => {
  const f = fixture();
  const pty = await f.start();
  f.send(" tail");
  f.end(9);
  await Promise.resolve();
  const seen: string[] = [];
  pty.onData((data) => seen.push(data));
  pty.onExit(({ exitCode }) => seen.push("EXIT=" + exitCode));
  await Promise.resolve();
  expect(seen.join("")).toBe("hello tailEXIT=9");
  expect(() => pty.write("too late")).toThrow();
  expect(f.port.write).not.toHaveBeenCalled();
});

it("deduplicates events dispatched synchronously during snapshot registration", async () => {
  const f = fixture();
  const read = f.port.snapshot.getMockImplementation()!;
  f.port.snapshot.mockImplementation(() => {
    const result = read();
    f.send("hello", 0);
    f.send("lo + tail", 3);
    f.end(23);
    return result;
  });
  const pty = await f.start();
  const seen: string[] = [];
  pty.onData((data) => seen.push(data));
  pty.onExit(({ exitCode }) => seen.push("EXIT=" + exitCode));
  await Promise.resolve();
  expect(seen.join("")).toBe("hello + tailEXIT=23");
});

it("does not replay a stale subscription after close or close a resource twice", async () => {
  const f = fixture({ raw: "done", alive: false, exitCode: 0 });
  const pty = await f.start();
  const data = vi.fn(),
    end = vi.fn();
  pty.onData(data);
  pty.onExit(end);
  pty.kill();
  pty.kill();
  await Promise.resolve();
  expect(data).not.toHaveBeenCalled();
  expect(end).not.toHaveBeenCalled();
  expect(f.unsubscribe).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
});

it.each(["snapshot", "subscribe", "abort"])(
  "reclaims a partially opened host PTY on %s",
  async (stage) => {
    const f = fixture();
    const fail = () => {
      throw new Error("broken setup");
    };
    if (stage === "snapshot") f.port.snapshot.mockImplementation(fail);
    if (stage === "subscribe") f.port.subscribe.mockImplementation(fail);
    const opening = f.start();
    if (stage === "abort") f.controller.abort();
    await expect(opening).rejects.toThrow();
    expect(f.close).toHaveBeenCalledOnce();
    if (stage === "snapshot") expect(f.unsubscribe).toHaveBeenCalledOnce();
  },
);

it("an invalid subscriber does not lose the other observer's data or exit", async () => {
  const f = fixture({ raw: "", alive: true, exitCode: null });
  const pty = await f.start();
  const fail = () => {
    throw new Error("old panel");
  };
  const data = vi.fn(),
    exit = vi.fn();
  pty.onData(fail);
  pty.onData(data);
  pty.onExit(fail);
  pty.onExit(exit);
  await Promise.resolve();
  f.send("live", 0);
  f.end(0);
  expect(data).toHaveBeenCalledExactlyOnceWith("live");
  expect(exit).toHaveBeenCalledExactlyOnceWith({ exitCode: 0 });
});

it("carries the hidden saved row with a split escape through a racing snapshot", async () => {
  const f = fixture();
  const prefix = "prompt\x1b[31";
  const raw = prefix + "mZ";
  const frame = {
    data: "cells",
    cols: 14,
    rows: 3,
    cursor: prefix.length,
    savedCursorRow: 3,
  };
  const read = f.port.snapshot.getMockImplementation()!;
  f.port.snapshot.mockImplementation(() => {
    f.send("mZ!", prefix.length);
    return { ...read(), frame, raw, nextCursor: raw.length };
  });
  const pty = await f.start();
  const chunks: string[] = [];
  pty.onData((data) => chunks.push(data));
  await Promise.resolve();
  expect(chunks.join("")).toBe(raw + "!");
  expect(pty.frame).toEqual({ ...frame, data: "cells\x1b[31" });
  pty.kill();
});

it.each([5, 13])(
  "discards a snapshot at %i outside the retained raw window",
  async (cursor) => {
    const f = fixture();
    const read = f.port.snapshot.getMockImplementation()!;
    f.port.snapshot.mockImplementation(() => ({
      ...read(),
      frame: { data: "other", cursor, cols: 14, rows: 3, savedCursorRow: 3 },
      baseOffset: 7,
      nextCursor: 12,
    }));
    const pty = await f.start();
    expect(pty.frame).toBeUndefined();
    pty.kill();
  },
);
