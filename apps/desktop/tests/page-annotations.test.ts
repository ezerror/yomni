import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { PageAnnotations } from "../src/main/web-preview/page-annotations";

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
    styles: { color: "rgb(0, 0, 0)" },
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
    ipc,
    frame,
    send,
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

it("keeps saved screenshots and numbering while cancelling or restarting selection", async () => {
  const f = fixture();
  f.receive();
  await Promise.resolve();
  const first = f.annotations.save(f.contents, f.token, "Move this heading");
  expect(first).toMatchObject({
    number: 1,
    comment: "Move this heading",
    screenshot: "data:image/png;base64,cG5n",
  });
  expect(f.annotations.state(f.contents)?.selecting).toBe("element");
  expect(f.annotations.take(f.contents, f.token)).toBeUndefined();
  f.annotations.cancel(f.contents);
  expect(f.annotations.state(f.contents)?.comments).toHaveLength(1);
  f.annotations.start(
    f.contents,
    "element",
    () => {},
    () => {},
  );
  const selection = f.annotations.edit(f.contents, first!.id)!;
  expect(selection.commentId).toBe(first!.id);
  expect(
    f.annotations.take(f.contents, selection.token)?.image.toString(),
  ).toBe("png");
  expect(
    f.annotations.save(f.contents, selection.token, "Updated")?.number,
  ).toBe(1);
  expect(f.annotations.state(f.contents)?.comments).toHaveLength(1);
  expect(f.annotations.remove(f.contents, first!.id)).toBe(true);
  expect(f.annotations.state(f.contents)?.comments).toEqual([]);
});

it("accepts region drags from element mode and updates only pending anchor position", async () => {
  const f = fixture();
  f.receive({ ...f.payload, mode: "region" });
  await Promise.resolve();
  expect(f.annotations.state(f.contents)?.selection?.mode).toBe("region");
  f.receive({
    ...f.payload,
    positionOnly: true,
    bounds: { x: 10, y: -20, width: 80, height: 50 },
  } as typeof f.payload);
  expect(f.annotations.state(f.contents)?.selection?.bounds.y).toBe(-20);
  expect(f.capturePage).toHaveBeenCalledTimes(1);
});

it("records style changes, captures the updated preview, and preserves them when editing", async () => {
  const f = fixture();
  f.receive();
  await Promise.resolve();
  f.annotations.style(f.contents, f.token, "color", "red");
  f.annotations.style(f.contents, f.token, "color", "blue");
  expect(f.annotations.state(f.contents)?.selection?.styleChanges).toEqual([
    { property: "color", previousValue: "rgb(0, 0, 0)", value: "blue" },
  ]);
  const capture = f.annotations.refreshCapture(f.contents, f.token);
  f.ipc.emit(
    "browser:annotation-capture-ready",
    { sender: f.contents, senderFrame: f.frame },
    { token: f.token },
  );
  await capture;
  expect(f.capturePage).toHaveBeenCalledTimes(2);
  const saved = f.annotations.save(f.contents, f.token, "Change the color")!;
  const edited = f.annotations.edit(f.contents, saved.id)!;
  expect(edited.styleChanges).toEqual(saved.styleChanges);
  expect(() =>
    f.annotations.style(f.contents, f.token, "color", "red"),
  ).toThrow();
});

it("tracks marker visibility and original preview without losing comments", async () => {
  const f = fixture();
  f.receive();
  await Promise.resolve();
  const saved = f.annotations.save(f.contents, f.token, "Check this")!;
  f.annotations.options(f.contents, {
    markersVisible: false,
    previewOriginal: true,
  });
  expect(f.annotations.state(f.contents)).toMatchObject({
    markersVisible: false,
    previewOriginal: true,
    comments: [{ id: saved.id }],
  });
  f.annotations.cancel(f.contents);
  expect(f.annotations.state(f.contents)).toMatchObject({
    previewOriginal: false,
    comments: [{ id: saved.id }],
  });
  f.annotations.forget(f.contents, [saved.id]);
  expect(f.annotations.state(f.contents)?.comments).toEqual([]);
});

it("forgets only the annotations included in a completed send", async () => {
  const f = fixture();
  f.receive();
  await Promise.resolve();
  const first = f.annotations.save(f.contents, f.token, "First")!;
  const secondToken = f.send.mock.calls.at(-1)![1].token;
  f.receive({ ...f.payload, token: secondToken });
  await Promise.resolve();
  const second = f.annotations.save(f.contents, secondToken, "Second")!;
  f.annotations.forget(f.contents, [first.id]);
  expect(f.annotations.state(f.contents)?.comments).toMatchObject([
    { id: second.id, number: 1 },
  ]);
});
