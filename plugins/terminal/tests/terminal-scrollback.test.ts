import { expect, test } from "vitest";
import { createTerminalScrollback } from "../ui/terminal-scrollback";

test("clears between replayed chunks without inserting any terminal escape bytes", () => {
  const order: string[] = [];
  const callbacks: (() => void)[] = [];
  const scrollback = createTerminalScrollback({
    write(data, callback) {
      callbacks.push(() => {
        order.push(String(data));
        callback?.();
      });
    },
  }, () => order.push("clear"));

  scrollback.remember([112]);
  scrollback.write("\x1b[31", 112, () => order.push("parsed"));
  scrollback.write("mnew", 116, () => order.push("parsed"));
  expect(order).toEqual([]);
  for (const callback of callbacks.splice(0)) callback();
  expect(order.splice(0)).toEqual(["\x1b[31", "clear", "", "parsed", "mnew", "parsed"]);

  scrollback.replay();
  scrollback.write("old\x1b[31mnew", 116, () => order.push("parsed"));
  for (const callback of callbacks.splice(0)) callback();
  expect(order.splice(0)).toEqual(["old\x1b[31", "clear", "mnew", "parsed"]);

  scrollback.replay();
  scrollback.write("retained after clear", 145, () => order.push("parsed"));
  for (const callback of callbacks.splice(0)) callback();
  expect(order).toEqual(["", "clear", "retained after clear", "parsed"]);
});
