import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  workbenchPage,
  nativeContributionCall,
  nativeServiceCall,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const desktop = fileURLToPath(new URL("../../", import.meta.url));
const artifacts = join(
  desktop,
  "artifacts/desktop",
  `personal-accounts-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const hosted = process.argv.includes("--hosted");
const report = {
  hosted,
  artifacts,
  checks: [],
  screenshots: [],
  pageErrors: [],
  consoleErrors: [],
  requests: [],
};
let user = {
  id: "c711ae1f-95c9-4d70-9f83-0ec81f755927",
  aud: "authenticated",
  role: "authenticated",
  email: "personal@example.com",
  email_confirmed_at: "2026-11-10T00:00:00Z",
  created_at: "2026-11-10T00:00:00Z",
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { display_name: "Personal preview" },
  identities: [],
};
let revoked = false;
const session = () => ({
  access_token: [
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
    Buffer.from(
      JSON.stringify({
        sub: user.id,
        exp: Math.floor(Date.now() / 1000) + 3600,
        role: "authenticated",
      }),
    ).toString("base64url"),
    "signature",
  ].join("."),
  refresh_token: "private-desktop-refresh",
  expires_in: 3600,
  token_type: "bearer",
  user,
});
const backend = createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = body ? JSON.parse(body) : {};
  report.requests.push({
    method: request.method,
    path: url.pathname,
    grant: url.searchParams.get("grant_type"),
  });
  response.setHeader("Content-Type", "application/json");
  response.setHeader("X-Supabase-Api-Version", "2024-01-01");
  let result = {},
    status = 200;
  if (url.pathname.endsWith("/settings"))
    result = { external: { google: true, github: true, email: true } };
  else if (url.pathname.endsWith("/signup")) result = { user, session: null };
  else if (url.pathname.endsWith("/token")) {
    if (
      url.searchParams.get("grant_type") === "password" &&
      input.password !== "preview-password-123"
    ) {
      status = 400;
      result = { code: "invalid_credentials", msg: "INTERNAL provider error" };
    } else {
      revoked = false;
      result = session();
    }
  } else if (url.pathname.endsWith("/verify")) {
    if (input.token !== "123456") {
      status = 403;
      result = { code: "otp_expired", msg: "INTERNAL expired code" };
    } else {
      revoked = false;
      result = session();
    }
  } else if (url.pathname.endsWith("/user")) {
    if (revoked) {
      status = 401;
      result = { code: "session_not_found", msg: "Revoked" };
    } else {
      if (input.data)
        user = {
          ...user,
          user_metadata: { ...user.user_metadata, ...input.data },
        };
      result = user;
    }
  } else if (url.pathname.endsWith("/logout")) revoked = true;
  else if (
    !url.pathname.endsWith("/recover") &&
    !url.pathname.endsWith("/resend")
  ) {
    status = 404;
  }
  response.writeHead(status).end(JSON.stringify(result));
});
await new Promise((resolve) => backend.listen(0, "127.0.0.1", resolve));
const config = parse(
  await readFile(join(desktop, "config/default.yml"), "utf8"),
);
if (!hosted)
  config.profiles.default.plugins["yomni.user-accounts"].config = {
    supabaseUrl: `http://127.0.0.1:${backend.address().port}`,
    supabasePublishableKey: "sb_publishable_fixture",
    callbackPort: 43183,
  };
const configFile = join(artifacts, "default.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import {app} from "electron";\napp.setPath("userData", ${JSON.stringify(profile)});\nawait import(${JSON.stringify(pathToFileURL(join(desktop, "out/main/index.js")).href)});\n`,
);
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_DEV_BRIDGE_DIR;
delete env.YOMNI_CONFIG;
let application, page, nativePid;
const launch = async () => {
  application = await electron.launch({
    args: [bootstrap],
    cwd: desktop,
    env,
    timeout: 60000,
  });
  application.process().stderr?.on("data", (chunk) => {
    const value = String(chunk);
    if (
      value.includes("Protected account session") ||
      value.includes("[yomni.shutdown]")
    )
      console.error(value);
  });
  nativePid = await application.evaluate(() => process.pid);
  page = await workbenchPage(application);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => report.pageErrors.push(error.message));
  page.on("console", (event) => {
    if (event.type() === "error") report.consoleErrors.push(event.text());
  });
};
const capture = async (name) => {
  await page.waitForTimeout(450);
  const path = join(artifacts, name + ".png");
  await page.screenshot({ path, animations: "disabled" });
  report.screenshots.push(path);
};
const appearance = async (locale, mode, width = 1100) => {
  await nativeServiceCall(page, "appearance", "setMode", { mode });
  await resizeNativeWorkbench(application, page, width, 800);
  await page.evaluate(
    ({ locale, mode }) => {
      localStorage.setItem("yomni.locale", locale);
      const theme = JSON.parse(localStorage.getItem("yomni.theme") || "{}");
      localStorage.setItem("yomni.theme", JSON.stringify({ ...theme, mode }));
    },
    { locale, mode },
  );
  await page.reload();
  await expect(page.locator(".account-login-card")).toBeVisible();
  await expect(page.locator(".account-login-close")).toHaveCount(0);
  await expect(
    page.locator(".window-caption-controls").getByRole("button"),
  ).toHaveCount(3);
  await expect(
    page
      .locator(".window-caption-controls")
      .getByRole("button", { name: /^(Close window|关闭窗口)$/ }),
  ).toHaveCount(1);
  await expect
    .poll(async () =>
      page.locator(".account-login-card").evaluate((element) => {
        const channels = getComputedStyle(element)
          .backgroundColor.match(/[\d.]+/g)
          .slice(0, 3)
          .map(Number);
        return channels.reduce((a, b) => a + b, 0) / 3 < 128;
      }),
    )
    .toBe(mode === "dark");
};
const fillEmailPassword = async (password = "preview-password-123") => {
  await page.getByLabel("Email", { exact: true }).fill("personal@example.com");
  await page.getByLabel("Password", { exact: true }).fill(password);
};
const accountCall = (method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.account-gate"],
    "userAuthentication",
    method,
    input,
  );
const readSession = () =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.account-gate"],
    "userSession",
    "session",
  );
const openSettings = async () => {
  await page.locator(".account-menu button[aria-haspopup]").first().click();
  await page.getByRole("menuitem", { name: /^(Settings|设置)/ }).click();
  const card = page.locator(".account-settings");
  await expect(card).toBeVisible({ timeout: 15000 });
  await expect(
    page
      .locator(".settings-nav")
      .getByRole("button", { name: /^(Account|个人账户)$/ }),
  ).toHaveCount(0);
  const box = await card.boundingBox();
  const firstPanel = await page
    .locator(".yomni-settings-panel")
    .first()
    .boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual(firstPanel.y);
  expect(Math.abs(box.x - firstPanel.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(box.width - firstPanel.width)).toBeLessThanOrEqual(1);
};
const accountAction = async (action) => {
  await page.locator(".account-profile-menu button[aria-haspopup]").click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
};
const guestWorkspace = async () => {
  const project = join(artifacts, "Guest project");
  await mkdir(project);
  const requestsBefore = report.requests.length;
  await page.getByRole("button", { name: "Skip sign-in" }).press("Enter");
  const menu = () =>
    page.getByRole("button", { name: "Account menu", exact: true }).first();
  await expect(menu()).toBeVisible({ timeout: 45000 });
  expect((await readSession()).user).toBeNull();
  await application.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, project);
  await page
    .locator('.project-picker button[aria-haspopup="dialog"]')
    .first()
    .click();
  const dialog = page.locator(".project-create-dialog");
  await dialog
    .getByRole("button", { name: "Add local folder", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Add project", exact: true })
    .click();
  const projectRow = () =>
    page.locator(".project-row").filter({ hasText: "Guest project" });
  await expect(projectRow()).toBeVisible();
  await capture("guest-project");
  await application.close();
  await launch();
  await expect(projectRow()).toBeVisible({ timeout: 45000 });
  expect((await readSession()).user).toBeNull();
  expect(
    report.requests
      .slice(requestsBefore)
      .every(({ path }) => path.endsWith("/settings")),
  ).toBe(true);
  await menu().click();
  const signIn = page.getByRole("menuitem", { name: "Sign in", exact: true });
  await expect(signIn).toBeVisible();
  await capture("guest-account-menu");
  await signIn.click();
  await expect(
    page.getByRole("button", { name: "Skip sign-in" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Skip sign-in" }).click();
  await openSettings();
  await expect(page.locator(".account-settings input")).toHaveCount(0);
  await capture("guest-general");
  await page
    .locator(".account-settings")
    .getByRole("button", { name: "Sign in" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Sign in", exact: true }),
  ).toBeVisible();
  report.checks.push(
    "Guest opens a local project, restarts without credentials and returns to sign-in from the account menu",
  );
};
try {
  await launch();
  await expect(page.locator(".account-login-card")).toBeVisible({
    timeout: 45000,
  });
  await appearance("en", "light");
  await expect(
    page.getByRole("heading", { name: "Sign in", exact: true }),
  ).toBeVisible();
  expect((await readSession()).configured).toBe(true);
  expect(await page.getByText(/administrator|manage accounts/i).count()).toBe(
    0,
  );
  if (hosted) {
    const { providers } = await readSession();
    for (const [provider, name] of [
      ["google", "Continue with Google"],
      ["github", "Continue with GitHub"],
    ]) {
      const button = page.getByRole("button", { name, exact: true });
      await expect(button).toBeVisible();
      if (providers.includes(provider)) await expect(button).toBeEnabled();
      else {
        await expect(button).toBeDisabled();
        await button.locator("..").hover();
        await expect(page.getByRole("tooltip")).toContainText(
          "not available yet",
        );
        await page.keyboard.press("Escape");
      }
    }
    await capture("hosted-email-light-en");
    await page
      .getByLabel("Email", { exact: true })
      .fill("yomni-acceptance@example.invalid");
    await page
      .getByLabel("Password", { exact: true })
      .fill("not-a-real-account-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText(
      /email or password is incorrect/,
    );
    await capture("hosted-safe-auth-error");
    report.checks.push(
      "Hosted Supabase settings and real invalid-credentials response",
    );
    await appearance("zh-CN", "dark", 560);
    await capture("hosted-email-dark-zh-narrow");
    await page.getByRole("button", { name: "创建账户", exact: true }).click();
    await capture("doorway-register-dark-zh-narrow");
    await appearance("zh-CN", "light", 780);
    await resizeNativeWorkbench(application, page, 780, 600);
    await capture("doorway-light-zh");
    await page.getByRole("button", { name: "创建账户", exact: true }).click();
    await capture("doorway-register-light-zh");
    await page.getByRole("button", { name: "返回登录", exact: true }).click();
    await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
    await capture("doorway-dark-zh");
    await page.getByRole("button", { name: "创建账户", exact: true }).click();
    await capture("doorway-register-dark-zh");
    expect(
      await page
        .locator(".account-login-card")
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    report.checks.push(
      "Hosted sign-in, English/Chinese, light/dark and narrow layout",
    );
  } else {
    await expect(
      page.getByRole("button", { name: "Continue with Google" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Continue with GitHub" }),
    ).toBeVisible();
    await capture("sign-in-light-en");
    await guestWorkspace();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByLabel("Email", { exact: true })).toBeFocused();
    await fillEmailPassword("wrong-password");
    await page
      .getByRole("button", { name: "Show password", exact: true })
      .click();
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute(
      "type",
      "text",
    );
    await page
      .getByRole("button", { name: "Hide password", exact: true })
      .click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText(
      "email or password is incorrect",
    );
    expect(await page.getByText("INTERNAL").count()).toBe(0);
    report.checks.push(
      "Validation, password visibility, Escape, sanitized login failure",
    );
    await appearance("zh-CN", "dark", 560);
    await capture("sign-in-dark-zh-narrow");
    await appearance("en", "light");
    await page
      .getByRole("button", { name: "Create account", exact: true })
      .click();
    await capture("registration-light-en");
    await fillEmailPassword();
    await page
      .getByLabel("Display name (optional)", { exact: true })
      .fill("Personal preview");
    await page
      .getByLabel("Confirm password", { exact: true })
      .fill("preview-password-123");
    await page
      .getByRole("button", { name: "Create account", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Verify email" }),
    ).toBeVisible();
    await page.getByLabel("Verification code", { exact: true }).fill("654321");
    await page.getByRole("button", { name: "Verify and continue" }).click();
    await expect(page.getByRole("alert")).toContainText("invalid or expired");
    await page.getByRole("button", { name: "Resend code" }).click();
    await capture("email-verification");
    await page.getByLabel("Verification code", { exact: true }).fill("123456");
    await page.getByRole("button", { name: "Verify and continue" }).click();
    await expect(page.locator(".account-login-card")).toHaveCount(0, {
      timeout: 45000,
    });
    report.checks.push(
      "Registration, verification, expired code, resend, enter workspace",
    );
    await openSettings();
    const editName = page.getByRole("button", {
      name: "Edit display name",
      exact: true,
    });
    await expect(editName).toContainText("Personal preview");
    await editName.click();
    const displayName = page.getByLabel("Display name", { exact: true });
    await displayName.fill("Discard this");
    await displayName.press("Escape");
    await expect(editName).toContainText("Personal preview");
    await editName.click();
    await displayName.fill("Updated personal name");
    await capture("edit-name");
    await displayName.press("Enter");
    await expect(editName).toContainText("Updated personal name");
    await page
      .getByRole("button", { name: "Account actions", exact: true })
      .click();
    await capture("profile-menu");
    await page.keyboard.press("Escape");
    await accountAction("Change password");
    await expect(
      page.getByRole("dialog", { name: "Change password" }),
    ).toBeVisible();
    await capture("change-password");
    await page.keyboard.press("Escape");
    await expect(editName).toBeVisible();
    await accountAction("Change password");
    await page
      .getByLabel("Current password", { exact: true })
      .fill("preview-password-123");
    await page
      .getByLabel("New password", { exact: true })
      .fill("new-preview-password");
    await page
      .getByLabel("Confirm password", { exact: true })
      .fill("new-preview-password");
    await page.getByRole("button", { name: "Save password" }).click();
    await expect(
      page.getByRole("dialog", { name: "Change password" }),
    ).toHaveCount(0);
    const avatarPicker = page.waitForEvent("filechooser");
    await page
      .getByRole("button", { name: "Edit avatar", exact: true })
      .click();
    await (await avatarPicker).setFiles(report.screenshots[0]);
    await expect(
      page.locator(".account-avatar-editor .user-avatar img"),
    ).toBeVisible();
    await accountAction("Use default avatar");
    await expect(
      page.locator(".account-avatar-editor .user-avatar img"),
    ).toHaveCount(0);
    report.checks.push("Avatar selection, native image conversion and removal");
    await capture("personal-profile-light-en");
    expect(await page.getByText(/administrator|manage accounts/i).count()).toBe(
      0,
    );
    report.checks.push(
      "Personal profile update, password change, no role or user-management UI",
    );
    if (process.argv.includes("--restart")) {
      const exited = new Promise((resolve) =>
        application.once("close", resolve),
      );
      await application.evaluate(({ app }) => {
        setTimeout(() => {
          app.quit();
          setTimeout(() => app.exit(0), 2000);
          setTimeout(() => process._debugEnd(), 100);
        }, 100);
      });
      await Promise.race([
        exited,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("Desktop acceptance shutdown timed out")),
            45000,
          ),
        ),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 800));
      await launch();
      await expect(page.locator(".account-login-card")).toHaveCount(0);
      await expect(page.locator(".account-menu").first()).toBeVisible({
        timeout: 45000,
      });
      await openSettings();
      await expect(page.locator(".account-profile-name")).toHaveText(
        "Updated personal name",
      );
      report.checks.push(
        "Encrypted session survives restart and server-validates identity",
      );
    } else {
      await page.reload();
      await expect(page.locator(".account-menu").first()).toBeVisible({
        timeout: 45000,
      });
      await openSettings();
      await expect(page.locator(".account-profile-name")).toHaveText(
        "Updated personal name",
      );
      report.checks.push("Public session and profile survive renderer reload");
    }
    await accountAction("Sign out");
    await expect(page.locator(".account-login-card")).toBeVisible();
    await page.getByRole("button", { name: "Forgot password?" }).click();
    await capture("forgot-password-light-en");
    await page
      .getByLabel("Email", { exact: true })
      .fill("personal@example.com");
    await page.getByRole("button", { name: "Send code" }).click();
    await page.getByLabel("Verification code", { exact: true }).fill("123456");
    await page
      .getByLabel("New password", { exact: true })
      .fill("reset-preview-password");
    await page
      .getByLabel("Confirm password", { exact: true })
      .fill("reset-preview-password");
    await capture("password-reset");
    await page.getByRole("button", { name: "Save password" }).click();
    await expect(page.locator(".account-login-card")).toHaveCount(0);
    report.checks.push(
      "Sign out, recovery code, reset password and return to workspace",
    );
    await openSettings();
    await accountAction("Sign out");
    await expect(page.locator(".account-login-card")).toBeVisible();
    await application.evaluate(({ shell }) => {
      shell.openExternal = async (value) => {
        const url = new URL(value);
        await fetch(
          url.searchParams.get("redirect_to") + "?code=desktop-oauth-code",
        );
      };
    });
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await expect(page.locator(".account-login-card")).toHaveCount(0);
    expect(report.requests.some((request) => request.grant === "pkce")).toBe(
      true,
    );
    report.checks.push(
      "System browser capability, loopback callback and SDK PKCE code exchange (local provider fixture)",
    );
    await openSettings();
    await page.locator(".account-menu button[aria-haspopup]").first().click();
    await capture("account-menu-open");
    await page.keyboard.press("Escape");
    await resizeNativeWorkbench(application, page, 760, 800);
    await nativeServiceCall(page, "appearance", "setMode", { mode: "dark" });
    await page.evaluate(() => {
      localStorage.setItem("yomni.locale", "zh-CN");
      const theme = JSON.parse(localStorage.getItem("yomni.theme") || "{}");
      localStorage.setItem(
        "yomni.theme",
        JSON.stringify({ ...theme, mode: "dark" }),
      );
    });
    await page.reload();
    await expect(page.locator(".account-menu").first()).toBeVisible();
    await openSettings();
    await expect
      .poll(() =>
        page
          .locator(".account-settings")
          .evaluate((element) =>
            element.closest("[data-theme]")?.getAttribute("data-theme"),
          ),
      )
      .toBe("dark");
    await capture("personal-profile-dark-zh-narrow");
    await page.getByRole("button", { name: "编辑头像", exact: true }).hover();
    await capture("avatar-hover-dark");
    await page.getByRole("button", { name: "账户操作", exact: true }).click();
    const passwordAction = page.getByRole("menuitem", {
      name: "修改密码",
      exact: true,
    });
    await expect(passwordAction).toBeVisible();
    await capture("profile-menu-dark");
    await passwordAction.click();
    await page.getByRole("button", { name: "忘记密码？", exact: true }).click();
    const reset = page.getByRole("dialog", { name: "重置密码", exact: true });
    await expect(reset).toBeVisible();
    await capture("profile-recovery-dark");
    await reset.getByLabel("验证码", { exact: true }).fill("123456");
    await reset
      .getByLabel("新密码", { exact: true })
      .fill("preview-password-456");
    const confirmation = reset.getByLabel("确认密码", { exact: true });
    const savePassword = reset.getByRole("button", {
      name: "保存密码",
      exact: true,
    });
    await confirmation.fill("preview-password-457");
    await savePassword.click();
    await expect(reset.getByText("两次输入的密码不一致。")).toBeVisible();
    await confirmation.fill("preview-password-456");
    await savePassword.click();
    await expect(reset).toBeHidden();
    await expect(page.locator(".account-profile-name")).toBeVisible();
    report.checks.push(
      "Profile dialog recovery, mismatch feedback and confirmed reset in Chinese",
    );
    await resizeNativeWorkbench(application, page, 1100, 800);
    await nativeServiceCall(page, "appearance", "setMode", { mode: "light" });
    await page.evaluate(() => {
      localStorage.setItem("yomni.locale", "en");
      const theme = JSON.parse(localStorage.getItem("yomni.theme") || "{}");
      localStorage.setItem(
        "yomni.theme",
        JSON.stringify({ ...theme, mode: "light" }),
      );
    });
    await page.reload();
    await expect(page.locator(".account-menu").first()).toBeVisible();
    report.checks.push(
      "Account menu, Escape, Chinese dark profile and narrow layout",
    );
  }
  expect(report.pageErrors).toEqual([]);
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(
    JSON.stringify(
      {
        artifacts,
        checks: report.checks,
        pageErrors: report.pageErrors,
        consoleErrors: report.consoleErrors,
      },
      null,
      2,
    ),
  );
} catch (error) {
  if (page) {
    await capture("failure").catch(() => {});
    report.failure = String(error);
    await writeFile(
      join(artifacts, "report.json"),
      JSON.stringify(report, null, 2),
    );
  }
  throw error;
} finally {
  if (nativePid) {
    try {
      process.kill(nativePid, "SIGKILL");
    } catch {}
  }
  backend.closeAllConnections();
  await new Promise((resolve) => backend.close(resolve));
}

process.exit(0);
