import { afterEach, expect, it, vi } from "vitest";
import { RemoteHostError } from "@modera/contracts";
import { projectApi } from "../apps/desktop/src/renderer/src/app/project-api";

afterEach(() => vi.unstubAllGlobals());

it("restores a typed project lifecycle error in the renderer realm", async () => {
  vi.stubGlobal("window", {
    modera: {
      projects: {
        remove: async () => ({
          ok: false,
          error: {
            code: "INVALID_STATE",
            source: "project-lifecycle",
            message: "项目仍有会话",
            retryable: false,
          },
        }),
      },
    },
  });
  const error = await projectApi.remove("project").catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "INVALID_STATE",
    source: "project-lifecycle",
    message: "项目仍有会话",
  });
});
