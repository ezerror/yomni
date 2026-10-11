import { expect, it, vi } from "vitest";
import { EnableTickets } from "../apps/desktop/src/main/plugins/enable-tickets";
import { HostError } from "../apps/desktop/src/main/infrastructure/host-error";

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
