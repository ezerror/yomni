import { expect, it } from "vitest";
import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { WindowDelivery } from "../src/main/platform/window-delivery";
const sender = () =>
  Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send(_channel: string, _value: unknown) {},
  });
it("delivers unrelated opaque topics concurrently and acknowledges only the actual destination", async () => {
  const transport = new WindowDelivery(),
    target = sender(),
    other = sender();
  const messages: {
    id: string;
    source: string;
    topic: string;
    payload: unknown;
  }[] = [];
  target.send = (_channel, value) => {
    messages.push(value as (typeof messages)[number]);
  };
  const requests = Array.from({ length: 48 }, (_, i) =>
    transport.request(
      target as unknown as WebContents,
      "example.provider",
      "example.topic." + i,
      { index: i },
      new AbortController().signal,
    ),
  );
  expect(messages).toHaveLength(48);
  transport.respond(
    other as unknown as WebContents,
    messages[0]!.id,
    "foreign",
  );
  for (const message of messages)
    transport.respond(
      target as unknown as WebContents,
      message.id,
      message.payload,
    );
  expect(await Promise.all(requests)).toEqual(
    Array.from({ length: 48 }, (_, i) => ({ index: i })),
  );
  expect(messages[0]).toMatchObject({
    source: "example.provider",
    topic: "example.topic.0",
  });
  expect(target.listenerCount("destroyed")).toBe(0);
});
it("releases pending window delivery on caller cancellation and native destruction", async () => {
  const transport = new WindowDelivery(),
    target = sender(),
    cancellation = new AbortController();
  const cancelled = transport.request(
    target as unknown as WebContents,
    "example.provider",
    "topic",
    {},
    cancellation.signal,
  );
  cancellation.abort(new Error("cancelled"));
  await expect(cancelled).rejects.toThrow("cancelled");
  const closed = transport.request(
    target as unknown as WebContents,
    "example.provider",
    "topic",
    {},
    new AbortController().signal,
  );
  target.emit("destroyed");
  await expect(closed).rejects.toThrow("window closed");
  expect(target.listenerCount("destroyed")).toBe(0);
});
