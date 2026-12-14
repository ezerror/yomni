import { expect } from "@playwright/test";

/** Native acceptance uses the declared root frontend and its ordinary service transport. */
export async function workbenchPage(application) {
  let page;
  await expect
    .poll(
      () => {
        page = application
          .windows()
          .find(
            (candidate) =>
              candidate.url().startsWith("yomni-application:") &&
              new URL(candidate.url()).pathname.endsWith("/index.html"),
          );
        return Boolean(page);
      },
      { timeout: 60000 },
    )
    .toBe(true);
  await page.waitForFunction(() => !!globalThis.yomniPlatform?.services);
  return page;
}

export function nativeServiceCall(page, alias, method, input = {}, options) {
  return page.evaluate(
    ({ alias, method, input, options }) =>
      globalThis.yomniPlatform.services.call(alias, method, input, options),
    { alias, method, input, options },
  );
}

export async function openFirstBot(page) {
  const group = page.locator(".yomni-assistant-list .yomni-animated-sidebar-group-label").first();
  if (await group.getAttribute("aria-expanded") === "false") await group.click();
  await page.locator(".yomni-assistant-list-item").first().click();
  await expect(page.locator(".assistant-plugin-content")).toBeVisible();
}

export async function openBotCreation(page, title) {
  await page.locator(".yomni-assistant-list").getByRole("button", {
    name: /New bot or group|新建伙伴或群聊/,
  }).click();
  await page.getByRole("menuitem", { name: title, exact: true }).click();
}

/** Open a team-bound session through the same run contract used by integrations. */
export async function openTeamConversation(page, projectId, selection, content) {
  const call = (alias, method, args, scope) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      { args },
      { scope },
    );
  const session = await call("workflowWrite", "create", [projectId], { projectId });
  const scope = { projectId, sessionId: session.id };
  await call(
    "runsCommands",
    "start",
    [{
      ...scope,
      content,
      selection,
      executor: { source: "yomni.agents.source", id: "engineering" },
    }],
    scope,
  );
  await expect.poll(async () =>
    (await call("workflowQuery", "get", [session.id], scope))?.executionBinding?.kind,
  ).toBe("team");
  await page.evaluate((sessionId) => {
    window.dispatchEvent(new CustomEvent("yomni.workbench.open-conversation", {
      detail: { sessionId },
    }));
  }, session.id);
  return session.id;
}

export async function openProjectDraft(page) {
  await page.locator(".app-sidebar-new").click();
  await expect(page.locator(".assistant-plugin-content")).toHaveCount(0);
}

/** Exercise the same contributor transport as the mounted UI, including nested ownership. */
export function nativeContributionCall(
  page,
  positions,
  alias,
  method,
  input = {},
  options,
) {
  return page.evaluate(
    async ({ positions, alias, method, input, options }) => {
      const rootSlot = positions[0];
      const callRoot = (request) =>
        globalThis.yomniPlatform.ui.slotCall({
          slot: rootSlot,
          locale: "en",
          request,
        });
      let call = callRoot;
      let rootMount;
      try {
        for (const slot of positions) {
          const opened = await call({ operation: "mount", slot, context: {} });
          rootMount ??= opened.id;
          const contribution = opened.snapshot.contributions[0];
          if (!contribution)
            throw new Error(
              `No contribution for ${slot}: ${opened.snapshot.diagnostics}`,
            );
          const parentCall = call;
          const { id: mount } = opened;
          const { handle } = contribution;
          call = (request) =>
            parentCall({ operation: "nested", mount, handle, request });
          if (slot === positions.at(-1))
            return await parentCall({
              operation: "service",
              mount,
              handle,
              request: { operation: "call", alias, method, input, ...options },
            });
        }
      } finally {
        if (rootMount)
          await callRoot({ operation: "dispose", mount: rootMount });
      }
    },
    { positions, alias, method, input, options },
  );
}

/** Personal-account acceptance signs in to an explicitly supplied test identity. Never create production users implicitly. */
export async function prepareAccount(page, credentials = {}) {
  await page.waitForFunction(() => !!globalThis.yomniPlatform?.services);
  const call = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.account-gate"],
      alias,
      method,
      input,
    );
  const session = await call("userSession", "session");
  if (session.user) return;
  const email =
    credentials.email ??
    process.env.YOMNI_TEST_ACCOUNT_EMAIL ??
    process.env.YOMNI_TEST_ACCOUNT_EMAIL;
  const password = credentials.email
    ? credentials.password
    : (process.env.YOMNI_TEST_ACCOUNT_PASSWORD ??
      process.env.YOMNI_TEST_ACCOUNT_PASSWORD);
  if (!email || !password)
    throw new Error(
      "Configure YOMNI_TEST_ACCOUNT_EMAIL and YOMNI_TEST_ACCOUNT_PASSWORD for a dedicated Supabase test account, or run personal-accounts.e2e.mjs with its isolated local Auth fixture.",
    );
  await call("userAuthentication", "login", { email, password });
}

/** Collects the real clone subscription; no domain API object is installed on the page. */
export async function collectServiceEvents(page, alias, event, key, field) {
  return page.evaluate(
    async ({ alias, event, key, field }) => {
      const services = globalThis.yomniPlatform.services;
      const channel = await services.open({
        kind: "subscription",
        alias,
        method: event,
      });
      globalThis[key] = [];
      void (async () => {
        try {
          while (true) {
            const chunk = await services.next(channel.id);
            if (chunk.done) break;
            const value = field ? chunk.value[field] : chunk.value;
            if (value !== undefined) globalThis[key].push(value);
          }
        } finally {
          await services.close(channel.id).catch(() => {});
        }
      })().catch(() => {});
      return channel.id;
    },
    { alias, event, key, field },
  );
}
