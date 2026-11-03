import { stubFrontendServiceCall } from "../../../tools/test-fixtures/frontend-service";
import { afterEach, expect, it, vi } from "vitest";
import { RemoteHostError } from "@anypal/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { usePluginActions } from "../ui/plugin-api";

function actions() {
  let result!: ReturnType<typeof usePluginActions>;
  function Capture() {
    result = usePluginActions();
    return null;
  }
  renderToStaticMarkup(createElement(Capture));
  return result;
}

afterEach(() => vi.unstubAllGlobals());

it("restores a typed plugin lifecycle error in the renderer realm", async () => {
  stubFrontendServiceCall(() => ({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "plugin-lifecycle",
      message: "Core plugins cannot be uninstalled",
      retryable: false,
    },
  }));
  const error = await actions()
    .pluginApi.remove("example.core")
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "INVALID_STATE",
    source: "plugin-lifecycle",
    retryable: false,
  });
});

it("restores a typed plugin authorization error in the renderer realm", async () => {
  stubFrontendServiceCall(() => ({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "plugin-authorization",
      message: "Plugin confirmation expired or changed",
      retryable: true,
    },
  }));
  const error = await actions()
    .pluginApi.setEnabled("example.plugin", true)
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "INVALID_STATE",
    source: "plugin-authorization",
    retryable: true,
  });
});

it("restores a typed plugin configuration conflict in the renderer realm", async () => {
  stubFrontendServiceCall(() => ({
    ok: false,
    error: {
      code: "CONFLICT",
      source: "plugin-config",
      message: "Configuration changed",
      retryable: true,
    },
  }));
  const error = await actions()
    .pluginApi.saveConfig({
      id: "example.plugin",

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
  stubFrontendServiceCall(() => ({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "plugin-catalog",
      message: "Plugin already installed",
      retryable: false,
    },
  }));
  const error = await actions()
    .pluginApi.importDirectory()
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "INVALID_STATE",
    source: "plugin-catalog",
    retryable: false,
  });
});

it("restores a missing plugin confirmation error in the renderer realm", async () => {
  stubFrontendServiceCall(() => ({
    ok: false,
    error: {
      code: "NOT_FOUND",
      source: "plugin-catalog",
      message: "Plugin not found",
      retryable: false,
    },
  }));
  const error = await actions()
    .pluginApi.prepareEnable("example.missing", true)
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "NOT_FOUND",
    source: "plugin-catalog",
    retryable: false,
  });
});

it("restores a missing plugin configuration error in the renderer realm", async () => {
  stubFrontendServiceCall(() => ({
    ok: false,
    error: {
      code: "NOT_FOUND",
      source: "plugin-config",
      message: "Plugin not found",
      retryable: false,
    },
  }));
  const error = await actions()
    .pluginApi.config("example.missing")
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "NOT_FOUND",
    source: "plugin-config",
    retryable: false,
  });
});

it("restores a stale market selection error in the renderer realm", async () => {
  stubFrontendServiceCall(() => ({
    ok: false,
    error: {
      code: "CONFLICT",
      source: "plugin-market",
      message: "Market selection changed; refresh and retry",
      retryable: true,
    },
  }));
  const error = await actions()
    .pluginMarketApi.confirmInstall("review-token")
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "CONFLICT",
    source: "plugin-market",
    retryable: true,
  });
});

it("restores a revision validation error in the renderer realm", async () => {
  stubFrontendServiceCall(() => ({
    ok: false,
    error: {
      code: "INVALID_STATE",
      source: "plugin-revision",
      message: "Candidate is not validated",
      retryable: false,
    },
  }));
  const error = await actions()
    .pluginRevisionApi.replace("11111111-1111-4111-8111-111111111111")
    .catch((cause) => cause);
  expect(error).toBeInstanceOf(RemoteHostError);
  expect(error).toMatchObject({
    code: "INVALID_STATE",
    source: "plugin-revision",
    retryable: false,
  });
});
