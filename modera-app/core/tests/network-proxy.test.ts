import { expect, it } from "vitest";
import {
  applyProxyEnvAssignments,
  chromiumProxyConfig,
  envProxyBypass,
  normalizeNetworkProxy,
  parseProxyUrl,
  proxyEnvAssignments,
  redactProxyUrl,
  restoreProxyEnv,
  snapshotProxyEnv,
  stripProxyEnv,
  validateNetworkProxy,
} from "../packages/contracts/src/network-proxy";
import {
  childProxyEnv,
  currentNetworkProxySettings,
  setCurrentNetworkProxySettings,
} from "../apps/desktop/src/main/network/network-proxy-state";

it("parses http, socks5 and credentialed proxy URLs", () => {
  const http = parseProxyUrl("http://127.0.0.1:7890");
  expect(http.ok && http.value.scheme).toBe("http");
  expect(http.ok && http.value.isSocks).toBe(false);

  const socks = parseProxyUrl("socks5://127.0.0.1:1080");
  expect(socks.ok && socks.value.isSocks).toBe(true);

  const cred = parseProxyUrl("http://user:p%40ss@host:8080");
  expect(cred.ok && cred.value.username).toBe("user");
  expect(cred.ok && cred.value.password).toBe("p@ss");
  expect(cred.ok && cred.value.href).toBe("http://user:p%40ss@host:8080");
});

it("rejects malformed or unsupported proxy URLs", () => {
  expect(parseProxyUrl("").ok).toBe(false);
  expect(parseProxyUrl("not a url").ok).toBe(false);
  expect(parseProxyUrl("ftp://host:21").ok).toBe(false);
  expect(parseProxyUrl("http://host:70000").ok).toBe(false);
  expect(parseProxyUrl("http://ho st:8080").ok).toBe(false);
});

it("normalizes unknown input to the system mode", () => {
  expect(normalizeNetworkProxy(null)).toEqual({ mode: "system" });
  expect(normalizeNetworkProxy({ mode: "nonsense" })).toEqual({
    mode: "system",
  });
  expect(normalizeNetworkProxy({ mode: "custom", url: "http://p:1" })).toEqual({
    mode: "custom",
    url: "http://p:1",
  });
});

it("validates a custom proxy and drops bypass only when empty", () => {
  expect(validateNetworkProxy({ mode: "custom", url: "" }).ok).toBe(false);
  const ok = validateNetworkProxy({
    mode: "custom",
    url: "http://p:8080",
    bypass: " corp.example ",
  });
  expect(ok.ok && ok.value).toEqual({
    mode: "custom",
    url: "http://p:8080",
    bypass: "corp.example",
  });
  const system = validateNetworkProxy({ mode: "system", url: "http://x:1" });
  expect(system.ok && system.value).toEqual({ mode: "system" });
});

it("assigns both cases plus NODE_USE_ENV_PROXY for http proxies", () => {
  const assignments = proxyEnvAssignments({
    mode: "custom",
    url: "http://p:8080",
  });
  expect(assignments.HTTPS_PROXY).toBe("http://p:8080");
  expect(assignments.https_proxy).toBe("http://p:8080");
  expect(assignments.ALL_PROXY).toBe("http://p:8080");
  expect(assignments.NODE_USE_ENV_PROXY).toBe("1");
  expect(assignments.NO_PROXY).toBe("localhost,127.0.0.1,::1");
  expect(assignments.no_proxy).toBe("localhost,127.0.0.1,::1");
});

it("omits HTTP(S)_PROXY for socks proxies but keeps ALL_PROXY", () => {
  const assignments = proxyEnvAssignments({
    mode: "custom",
    url: "socks5://p:1080",
  });
  expect(assignments.HTTP_PROXY).toBeNull();
  expect(assignments.HTTPS_PROXY).toBeNull();
  expect(assignments.ALL_PROXY).toBe("socks5://p:1080");
});

it("nulls every key when not in custom mode so nothing leaks", () => {
  const direct = proxyEnvAssignments({ mode: "direct" });
  for (const value of Object.values(direct)) expect(value).toBeNull();
});

it("drops the Chromium <local> token from the env bypass list", () => {
  expect(envProxyBypass({ mode: "custom", url: "http://p:1" })).toBe(
    "localhost,127.0.0.1,::1",
  );
});

it("applies, strips and restores proxy env without residue", () => {
  const env: Record<string, string | undefined> = {
    HTTPS_PROXY: "http://old:1",
    PATH: "/usr/bin",
  };
  const snapshot = snapshotProxyEnv(env);
  applyProxyEnvAssignments(
    proxyEnvAssignments({ mode: "custom", url: "http://new:2" }),
    env,
  );
  expect(env.HTTPS_PROXY).toBe("http://new:2");
  expect(env.PATH).toBe("/usr/bin");
  restoreProxyEnv(snapshot, env);
  expect(env.HTTPS_PROXY).toBe("http://old:1");
  expect(stripProxyEnv({ ...env, NO_PROXY: "x" }).NO_PROXY).toBeUndefined();
});

it("builds a Chromium rule config and drops credentials it cannot carry", () => {
  const plain = chromiumProxyConfig({ mode: "custom", url: "http://p:8080" });
  expect(plain).toEqual({
    proxyRules: "http://p:8080",
    proxyBypassRules: "localhost,127.0.0.1,::1,<local>",
  });
  const cred = chromiumProxyConfig({
    mode: "custom",
    url: "http://user:pass@p:8080",
  });
  expect("proxyRules" in cred && cred.proxyRules).toBe("http://p:8080");
  expect(chromiumProxyConfig({ mode: "direct" })).toEqual({ mode: "direct" });
  expect(chromiumProxyConfig({ mode: "system" })).toEqual({ mode: "system" });
});

it("redacts a proxy password but keeps the username", () => {
  expect(redactProxyUrl("http://user:secret@p:8080")).toBe(
    "http://user:***@p:8080",
  );
  expect(redactProxyUrl("http://p:8080")).toBe("http://p:8080");
});

it("childProxyEnv returns a copy untouched in system mode", () => {
  setCurrentNetworkProxySettings({ mode: "system" });
  const base = { PATH: "/bin", HTTPS_PROXY: "http://existing:1" };
  const env = childProxyEnv(base);
  expect(env).toEqual(base);
  expect(env).not.toBe(base);
});
it("forwards resolved Windows system proxy to a desktop-launched CLI with no proxy environment", () => {
  setCurrentNetworkProxySettings({ mode: "system" }, "http://127.0.0.1:7897");
  expect(childProxyEnv({ PATH: "/bin" })).toMatchObject({
    PATH: "/bin",
    HTTPS_PROXY: "http://127.0.0.1:7897",
    HTTP_PROXY: "http://127.0.0.1:7897",
  });
  expect(currentNetworkProxySettings()).toEqual({ mode: "system" });
  setCurrentNetworkProxySettings({ mode: "direct" });
  expect(
    childProxyEnv({ HTTPS_PROXY: "http://127.0.0.1:7897" }).HTTPS_PROXY,
  ).toBeUndefined();
  setCurrentNetworkProxySettings({ mode: "system" });
});

it("childProxyEnv injects a custom proxy and strips stale values in direct mode", () => {
  setCurrentNetworkProxySettings({ mode: "custom", url: "http://proxy:7890" });
  const custom = childProxyEnv({ PATH: "/bin", HTTPS_PROXY: "http://old:1" });
  expect(custom.HTTPS_PROXY).toBe("http://proxy:7890");
  expect(custom.NO_PROXY).toBe("localhost,127.0.0.1,::1");

  setCurrentNetworkProxySettings({ mode: "direct" });
  const direct = childProxyEnv({ PATH: "/bin", HTTPS_PROXY: "http://old:1" });
  expect(direct.HTTPS_PROXY).toBeUndefined();
  expect(direct.PATH).toBe("/bin");

  // Reset so a later test in the same process starts from the default.
  setCurrentNetworkProxySettings({ mode: "system" });
  expect(currentNetworkProxySettings()).toEqual({ mode: "system" });
});
