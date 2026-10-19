import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { PageAnnotations } from "../apps/desktop/src/main/web-preview/page-annotations";

function fixture() {
  const emitter = new EventEmitter();
  const ipc = new EventEmitter();
  const frame = {};
  const image = {
    isEmpty: () => false,
    getSize: () => ({ width: 80, height: 50 }),
    toPNG: () => Buffer.from("png"),
    toDataURL: () => "data:image/png;base64,cG5n",
  };
  const capturePage = vi.fn(async () => image);
  const send = vi.fn();
  let url = "https://example.com/";
  const contents = Object.assign(emitter, {
    ipc,
    mainFrame: frame,
    send,
    capturePage,
    isDestroyed: () => false,
    getURL: () => url,
    getTitle: () => "Example",
  }) as unknown as WebContents;
  const annotations = new PageAnnotations();
  const changed = vi.fn();
  annotations.start(contents, "element", () => {}, changed);
  const token = send.mock.calls[0]![1].token;
  const payload = {
    token,
    mode: "element",
    bounds: { x: 10, y: 10, width: 80, height: 50 },
    viewport: { width: 800, height: 600 },
    text: "Hello",
    selector: "h1",
  };
  const receive = (
    data = payload,
    source = contents,
    sourceFrame: unknown = frame,
  ) =>
    ipc.emit(
      "browser:annotation-selection",
      { sender: source, senderFrame: sourceFrame },
      data,
    );
  return {
    annotations,
    contents,
    capturePage,
    payload,
    receive,
    token,
    emitter,
    setURL: (value: string) => {
      url = value;
    },
  };
}

it("accepts only the active token from the owned main frame", async () => {
  const f = fixture();
  f.receive({ ...f.payload, token: "stale" });
  f.receive(f.payload, f.contents, {});
  f.receive(f.payload, {} as WebContents);
  expect(f.capturePage).not.toHaveBeenCalled();
  f.receive();
  await Promise.resolve();
  expect(f.annotations.state(f.contents)?.selection?.text).toBe("Hello");
  expect(f.annotations.take(f.contents, f.token)?.image.toString()).toBe("png");
  expect(f.annotations.take(f.contents, f.token)).toBeDefined();
  f.annotations.cancel(f.contents);
  expect(f.annotations.take(f.contents, f.token)).toBeUndefined();
});

it("invalidates selections on navigation and discards an in-flight screenshot", async () => {
  const f = fixture();
  let complete!: (value: Awaited<ReturnType<typeof f.capturePage>>) => void;
  f.capturePage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  f.receive();
  f.emitter.emit(
    "did-start-navigation",
    {},
    "https://other.test/",
    false,
    true,
  );
  f.setURL("https://other.test/");
  complete({
    isEmpty: () => false,
    getSize: () => ({ width: 80, height: 50 }),
    toPNG: () => Buffer.from("late"),
    toDataURL: () => "late",
  });
  await Promise.resolve();
  expect(f.annotations.state(f.contents)).toBeUndefined();
});

it("rejects rectangles outside the captured viewport", () => {
  const f = fixture();
  f.receive({ ...f.payload, bounds: { x: 799, y: 0, width: 20, height: 20 } });
  expect(f.capturePage).not.toHaveBeenCalled();
});
