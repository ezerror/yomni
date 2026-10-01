import { describe, expect, it, vi } from "vitest";
import { HostError } from "../apps/desktop/src/main/infrastructure/host-error";
import { McpConnectionLease } from "../apps/desktop/src/main/mcp/mcp-connection-lease";

describe("McpConnectionLease", () => {
  it("keeps the connection open until the lease closes and releases it once", async () => {
    const connection = {
      open: vi.fn(async () => ["search"]),
      close: vi.fn(async () => {}),
    };
    const lease = await McpConnectionLease.open(connection);
    expect(lease.names).toEqual(["search"]);
    expect(connection.close).not.toHaveBeenCalled();
    await lease.close();
    await lease.close();
    expect(connection.close).toHaveBeenCalledTimes(1);
  });

  it("closes a partially opened connection and returns a typed failure", async () => {
    const connection = {
      open: vi.fn(async (): Promise<string[]> => {
        throw new Error("unavailable");
      }),
      close: vi.fn(async () => {}),
    };
    await expect(McpConnectionLease.open(connection)).rejects.toMatchObject({
      code: "CONNECTION_FAILED",
      source: "mcp",
      retryable: true,
      message: "unavailable",
    } satisfies Partial<HostError>);
    expect(connection.close).toHaveBeenCalledOnce();
  });
});
