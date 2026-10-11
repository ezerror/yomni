import { afterEach, expect, it, vi } from "vitest";
import { RemoteHostError } from "@modera/contracts";
import {
  pluginApi,
  pluginMarketApi,
  pluginRevisionApi,
} from "../apps/desktop/src/renderer/src/app/plugin-api";

afterEach(() => vi.unstubAllGlobals());

it("restores a typed plugin lifecycle error in the renderer realm", async () => {
  vi.stubGlobal("window", {
    modera: {
      plugins: {
        remove: async () => ({
          ok: false,
          error: {
            code: "INVALID_STATE",
            source: "plugin-lifecycle",
            message: "Core plugins cannot be uninstalled",
            retryable: false,
          },
        }),
      },
    },
  });
  const error = await pluginApi.remove("example.core").catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "INVALID_STATE",
    source: "plugin-lifecycle",
    retryable: false,
  });
});

it("restores a typed plugin authorization error in the renderer realm", async () => {
  vi.stubGlobal("window", {
    modera: {
      plugins: {
        setEnabled: async () => ({
          ok: false,
          error: {
            code: "INVALID_STATE",
            source: "plugin-authorization",
            message: "Plugin confirmation expired or changed",
            retryable: true,
          },
        }),
      },
    },
  });
  const error = await pluginApi
    .setEnabled("example.plugin", null, true)
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "INVALID_STATE",
    source: "plugin-authorization",
    retryable: true,
  });
});

it("restores a typed plugin configuration conflict in the renderer realm", async () => {
  vi.stubGlobal("window", {
    modera: {
      plugins: {
        saveConfig: async () => ({
          ok: false,
          error: {
            code: "CONFLICT",
            source: "plugin-config",
            message: "Configuration changed",
            retryable: true,
          },
        }),
      },
    },
  });
  const error = await pluginApi
    .saveConfig({
      id: "example.plugin",
      projectId: null,
      revision: 0,
      overrides: {},
    })
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "CONFLICT",
    source: "plugin-config",
    retryable: true,
  });
});

it("restores a duplicate plugin import error in the renderer realm", async () => {
  vi.stubGlobal("window", {
    modera: {
      plugins: {
        importDirectory: async () => ({
          ok: false,
          error: {
            code: "INVALID_STATE",
            source: "plugin-catalog",
            message: "Plugin already installed",
            retryable: false,
          },
        }),
      },
    },
  });
  const error = await pluginApi.importDirectory().catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "INVALID_STATE",
    source: "plugin-catalog",
    retryable: false,
  });
});

it("restores a missing plugin confirmation error in the renderer realm", async () => {
  vi.stubGlobal("window", {
    modera: {
      plugins: {
        prepareEnable: async () => ({
          ok: false,
          error: {
            code: "NOT_FOUND",
            source: "plugin-catalog",
            message: "Plugin not found",
            retryable: false,
          },
        }),
      },
    },
  });
  const error = await pluginApi
    .prepareEnable("example.missing", null, true)
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "NOT_FOUND",
    source: "plugin-catalog",
    retryable: false,
  });
});

it("restores a missing plugin configuration error in the renderer realm", async () => {
  vi.stubGlobal("window", {
    modera: {
      plugins: {
        config: async () => ({
          ok: false,
          error: {
            code: "NOT_FOUND",
            source: "plugin-config",
            message: "Plugin not found",
            retryable: false,
          },
        }),
      },
    },
  });
  const error = await pluginApi
    .config("example.missing", null)
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "NOT_FOUND",
    source: "plugin-config",
    retryable: false,
  });
});

it("restores a stale market selection error in the renderer realm", async () => {
  vi.stubGlobal("window", {
    modera: {
      plugins: {
        market: {
          install: async () => ({
            ok: false,
            error: {
              code: "CONFLICT",
              source: "plugin-market",
              message: "Market selection changed; refresh and retry",
              retryable: true,
            },
          }),
        },
      },
    },
  });
  const error = await pluginMarketApi
    .install("example.market", "a".repeat(64))
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "CONFLICT",
    source: "plugin-market",
    retryable: true,
  });
});

it("restores a revision validation error in the renderer realm", async () => {
  vi.stubGlobal("window", {
    modera: {
      plugins: {
        revisions: {
          replace: async () => ({
            ok: false,
            error: {
              code: "INVALID_STATE",
              source: "plugin-revision",
              message: "Candidate is not validated",
              retryable: false,
            },
          }),
        },
      },
    },
  });
  const error = await pluginRevisionApi
    .replace("11111111-1111-4111-8111-111111111111")
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "INVALID_STATE",
    source: "plugin-revision",
    retryable: false,
  });
});
