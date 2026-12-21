import { expect, it, vi } from "vitest";
import { z } from "zod";
import type { PluginSlotRequest } from "@yomni/contracts";
import { slotRequestSchema } from "../../../packages/plugin-host/src/slots/request-schema";

const mount = "11111111-1111-4111-8111-111111111111";
const handle = "22222222-2222-4222-8222-222222222222";
const channel = "33333333-3333-4333-8333-333333333333";
const nested = (request: unknown) => ({
  operation: "nested",
  mount,
  handle,
  request,
});
const service = (request: unknown) => ({
  operation: "service",
  mount,
  handle,
  request,
});

const requests: PluginSlotRequest[] = [
  { operation: "mount", slot: "example.body", context: { locale: "en" } },
  { operation: "mount", slot: "example.body", context: {}, preload: true },
  { operation: "snapshot", mount },
  { operation: "dispose", mount },
  { operation: "update", mount, context: { selected: "second" } },
  {
    operation: "invoke",
    mount,
    handle,
    command: "example.read",
    input: { filename: "notes.txt" },
    readOnly: true,
  },
  { operation: "module", mount, handle },
  {
    operation: "service",
    mount,
    handle,
    request: {
      operation: "call",
      alias: "catalog",
      method: "read",
      input: { selected: "first" },
      binding: { provider: "example.data", service: "example.data.api" },
      scope: { projectId: "project", sessionId: "session" },
      timeoutMs: 1000,
    },
  },
  {
    operation: "service",
    mount,
    handle,
    request: {
      operation: "open",
      alias: "catalog",
      method: "changed",
      kind: "subscription",
    },
  },
  {
    operation: "service",
    mount,
    handle,
    request: { operation: "next", id: channel },
  },
  {
    operation: "service",
    mount,
    handle,
    request: { operation: "close", id: channel },
  },
];

it.each(requests.map((request) => [request.operation, request] as const))(
  "parses %s requests through several nested contributor slots",
  (_operation, request) => {
    const raw = nested(nested(nested(request)));
    expect(slotRequestSchema.parse(raw)).toEqual(raw);
  },
);

it.each([
  { operation: "snapshot", mount, extra: true },
  { operation: "snapshot", mount: "unknown" },
  { operation: "invoke", mount, handle, command: "", input: {} },
  { operation: "module", mount, handle: "unknown" },
  nested({ operation: "unknown", mount }),
  { ...nested({ operation: "snapshot", mount }), extra: true },
  nested({ operation: "snapshot", mount, extra: true }),
  nested(
    service({
      operation: "call",
      alias: "catalog",
      method: "read",
      extra: true,
    }),
  ),
  nested(
    service({
      operation: "open",
      alias: "catalog",
      method: "read",
      kind: "unknown",
    }),
  ),
  nested(service({ operation: "next", id: "unknown" })),
  nested(
    service({
      operation: "call",
      alias: "catalog",
      method: "read",
      scope: { runId: "foreign" },
    }),
  ),
])(
  "rejects malformed requests and extra fields at every recursive level (%#)",
  (request) => {
    expect(() => slotRequestSchema.parse(request)).toThrow(z.ZodError);
  },
);

it("validates each changing nested request without reconstructing its schemas", () => {
  const strict = vi.spyOn(z.ZodObject.prototype, "strict");
  try {
    for (let revision = 0; revision < 100; ++revision) {
      const raw = nested(
        nested({
          operation: "invoke",
          mount,
          handle,
          command: "example.read",
          input: { revision },
          readOnly: true,
        }),
      );
      expect(slotRequestSchema.parse(raw)).toEqual(raw);
    }
    expect(() =>
      slotRequestSchema.parse(
        nested(nested({ operation: "snapshot", mount: "invalid" })),
      ),
    ).toThrow(z.ZodError);
    expect(strict.mock.calls.length).toBe(0);
  } finally {
    strict.mockRestore();
  }
});
