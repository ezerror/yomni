import { expect, it, vi } from "vitest";
import { EnableTickets } from "../src/main/plugins/enable-tickets";
import { HostError } from "../src/main/infrastructure/host-error";

it("binds confirmation, rejects replay and expires", () => {
  const tickets = new EnableTickets();
  const token = tickets.issue("window+scope+manifest");
  tickets.consume(token, "window+scope+manifest");
  expect(() => tickets.consume(token, "window+scope+manifest")).toThrow(
    HostError,
  );
  expect(() => tickets.consume(tickets.issue("a"), "b")).toThrow();
  vi.useFakeTimers();
  try {
    const stale = tickets.issue("c");
    vi.advanceTimersByTime(120001);
    expect(() => tickets.consume(stale, "c")).toThrow();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps every outstanding unexpired confirmation", () => {
  const tickets = new EnableTickets();
  const tokens = Array.from({ length: 64 }, (_, index) =>
    tickets.issue(String(index)),
  );
  for (const [index, token] of tokens.entries())
    expect(() => tickets.consume(token, String(index))).not.toThrow();
});
