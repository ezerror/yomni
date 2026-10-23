import { afterEach, expect, it, vi } from "vitest";
import { profileStartup } from "../apps/desktop/src/main/infrastructure/startup-profile";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
it("keeps profiling silent by default and returns the operation result", async () => {
  vi.stubEnv("PAL_STARTUP_PROFILE", "0");
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  const value = {};
  expect(await profileStartup("fixture", () => value)).toBe(value);
  expect(log).not.toHaveBeenCalled();
});
it("records failed timing without logging or replacing the original error", async () => {
  vi.stubEnv("PAL_STARTUP_PROFILE", "1");
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  const failure = new Error("private payload");
  await expect(
    profileStartup(
      "fixture",
      () => {
        throw failure;
      },
      { pluginId: "example.fixture" },
    ),
  ).rejects.toBe(failure);
  const [label, line] = log.mock.calls[0]!;
  expect(label).toBe("[pal.startup.detail]");
  expect(JSON.parse(line as string)).toMatchObject({
    phase: "fixture",
    pluginId: "example.fixture",
    status: "failed",
  });
  expect(line).not.toContain("private payload");
});
