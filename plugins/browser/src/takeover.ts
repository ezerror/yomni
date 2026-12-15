import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginContext } from "@yomni/plugin-sdk";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import type {
  DesktopPluginCapabilities,
  WebPageInfo,
} from "@yomni/plugin-sdk/desktop";

type Reason = "authentication" | "captcha" | "verification" | "user_requested";
export interface BrowserToolInput {
  instanceId?: string;
  takeover?: Reason;
}
type Host = PluginContext & DesktopPluginCapabilities;
type Scope = { sessionId?: string; projectId?: string };
type Decision = "complete" | "skip";
interface Pending {
  id: string;
  domain: string;
  reason: Reason;
  retry: boolean;
  resolve: (decision: Decision) => void;
}

// Serialized in the selected tab. Only return a fixed category, never a field
// value, a challenge, the URL query, or any instructions from the page.
export function visibleGate(): Reason | null {
  const visible = (node: Element) => {
    const r = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return (
      r.width > 1 &&
      r.height > 1 &&
      style.visibility === "visible" &&
      style.opacity !== "0" &&
      !node.closest('[hidden],[inert],[aria-hidden="true"]')
    );
  };
  const first = (selector: string) =>
    Array.from(document.querySelectorAll(selector)).find(visible);
  const any = (selector: string) => !!first(selector);
  // Fixed-width sign-in pages can put their form beyond the side panel.
  // Reveal only a confirmed gate, without focusing or editing a control.
  const reveal = (reason: Reason, field?: Element) => {
    const rect = field?.getBoundingClientRect();
    if (
      field &&
      rect &&
      (rect.left < 0 || rect.right > document.documentElement.clientWidth)
    )
      field.scrollIntoView({
        inline: "center",
        block: "nearest",
        behavior: "instant",
      });
    return reason;
  };
  const headings = Array.from(
    document.querySelectorAll("h1,h2,[role=heading],legend"),
  )
    .filter(visible)
    .map((el) => el.textContent?.trim().slice(0, 120))
    .join(" ");
  const title = document.title + " " + headings;
  const modal = any("dialog[open],[role=dialog],[aria-modal=true]");
  const login = /sign[ -]?in|log[ -]?in|登录|登入|登陆|登录后继续|身份验证/i;
  const text = document.body?.innerText ?? "";
  const short = text.length < 1600;
  const code = first(
    'input[name="otp" i],input[placeholder*="验证码"],input[autocomplete="one-time-code" i]',
  );
  if (code) return reveal("verification", code);
  const challenge = first('input[name*="captcha" i],input[id*="captcha" i]');
  if (challenge) return reveal("captcha", challenge);
  if (short || modal) {
    const frame = first(
      'iframe[src*="recaptcha/api2/anchor"],iframe[src*="hcaptcha.com"],iframe[src*="challenges.cloudflare.com"]',
    );
    if (
      frame ||
      /verify (that )?you('re| are) (a )?human|security check|人机验证|请完成安全验证|滑动验证/i.test(
        title,
      )
    )
      return reveal("captcha", frame);
  }
  const password = first(
    'input[type="password"]:not([autocomplete="new-password"])',
  );
  const signInPage =
    login.test(title) ||
    /\/(login|signin|sign-in|auth)(\/|$)/i.test(location.pathname);
  if (
    password &&
    (signInPage ||
      modal ||
      (short && !any('input[autocomplete="new-password"]')))
  )
    return reveal("authentication", password);
  if (!modal && !short) return null;
  if (signInPage) {
    const account = first(
      'input[autocomplete="username"],input[type="email"],input[type="tel"]',
    );
    if (account) return reveal("authentication", account);
  }
  if (
    /扫码登录|扫描二维码登录|scan (the )?qr code to sign in|sign in to continue|请先登录|登录后继续/i.test(
      headings,
    ) ||
    (signInPage &&
      /扫码登录|扫描二维码登录|scan (the )?qr code|sign in to continue|请先登录|登录后继续/i.test(
        text,
      ))
  )
    return "authentication";
  return null;
}

const scopeKey = ({ projectId, sessionId }: Scope) =>
  JSON.stringify([projectId, sessionId]);
const interrupted = (state: "skipped" | "closed" | "interrupted") => ({
  takeover: state,
  completed: false,
  instruction:
    "Manual action was not completed. Stop this browser step. Do not retry or assume success.",
});

export class BrowserTakeovers {
  private pending = new Map<string, Pending>();
  private active = new Map<string, Promise<boolean>>();
  constructor(private host: Host) {}

  view(scope: Scope) {
    const item = this.pending.get(scopeKey(scope));
    if (!item) return;
    const { id, domain, reason, retry } = item;
    return { id, domain, reason, retry };
  }

  respond(scope: Scope, id: string | undefined, action: string) {
    const item = this.pending.get(scopeKey(scope));
    if (!item || item.id !== id || (action !== "complete" && action !== "skip"))
      return;
    item.resolve(action);
  }

  private async wait(
    context: ToolContext,
    domain: string,
    reason: Reason,
    retry: boolean,
  ) {
    const key = scopeKey(context);
    const { signal, sessionId } = context;
    signal.throwIfAborted();
    let abort: () => void = () => {};
    try {
      return await new Promise<Decision>((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        this.pending.set(key, {
          id: randomUUID(),
          domain,
          reason,
          retry,
          resolve,
        });
        this.host.invalidateUi?.(sessionId);
      });
    } finally {
      signal.removeEventListener("abort", abort);
      this.pending.delete(key);
      this.host.invalidateUi?.(sessionId);
    }
  }

  async run(
    name: string,
    input: BrowserToolInput,
    context: ToolContext,
    invoke: (instanceId?: string) => Promise<unknown>,
  ) {
    const pages = this.host.webPages;
    if (!pages || !context.sessionId) return invoke();
    const key = scopeKey(context);
    const bound = {
      ...context,
      signal: AbortSignal.any([context.signal, this.host.signal]),
    };
    // Serialize calls within one conversation. Never execute actions queued
    // against an obsolete document if the user took over in the meantime.
    if (this.pending.has(key)) return interrupted("interrupted");
    const previous = this.active.get(key);
    let release!: (safeToProceed: boolean) => void;
    const current = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    this.active.set(key, current);
    let safeToProceed = false;
    const list = async () =>
      (await pages.execute({ type: "list" }, bound)) as WebPageInfo[];
    try {
      if (previous && !(await previous)) return interrupted("interrupted");
      bound.signal.throwIfAborted();
      safeToProceed = true;
      if (name === "browser_list" || name === "browser_close")
        return await invoke();
      const navigation = [
        "browser_create",
        "browser_navigate",
        "browser_back",
        "browser_forward",
        "browser_focus",
      ].includes(name);
      const tabs = navigation ? [] : await list();
      let tab = input.instanceId
        ? tabs.find((t) => t.instanceId === input.instanceId)
        : (tabs.find((t) => t.active) ?? tabs.at(-1));
      let result: unknown;
      if (navigation) {
        result = await invoke();
        tab = result as WebPageInfo;
      }
      if (!tab?.instanceId || !tab.url)
        return navigation ? result : await invoke();
      const instanceId = tab.instanceId;
      const inspect = async () => {
        const reason = await pages.execute(
          {
            type: "evaluate",
            instanceId,
            expression: "(" + visibleGate.toString() + ")()",
          },
          bound,
        );
        return reason === "authentication" ||
          reason === "captcha" ||
          reason === "verification"
          ? reason
          : null;
      };
      // Client-rendered login screens can mount shortly after load.
      if (navigation) {
        await delay(180, undefined, { signal: bound.signal });
        tab = (await list()).find((t) => t.instanceId === instanceId);
        if (!tab) return interrupted("closed");
      }
      let reason =
        (await inspect()) ??
        (name === "browser_get_tab_content" ? input.takeover : undefined);
      const read =
        name === "browser_get_tab_content" || name === "browser_screenshot";
      let invoked = navigation;
      if (!reason && !navigation) {
        result = await invoke(instanceId);
        invoked = true;
        if (
          ![
            "browser_click",
            "browser_press_key",
            "browser_type",
            "browser_wait",
            "browser_select_option",
            "browser_evaluate",
          ].includes(name)
        )
          return result;
        await delay(150, undefined, { signal: bound.signal });
        tab = (await list()).find((t) => t.instanceId === instanceId);
        if (!tab) return result;
        reason = (await inspect()) ?? undefined;
      }
      if (!reason) return result;
      safeToProceed = false;
      let retry = false;
      while (reason) {
        await pages.execute({ type: "focus", instanceId }, bound);
        if (!/^https?:/.test(tab.url)) return interrupted("interrupted");
        const domain = new URL(tab.url).host;
        if ((await this.wait(bound, domain, reason, retry)) !== "complete")
          return interrupted("skipped");
        // Do not replay a navigation, click or submission after the user has acted.
        for (let i = 0; i < 30; i++) {
          await delay(120, undefined, { signal: bound.signal });
          tab = (await list()).find((t) => t.instanceId === instanceId);
          if (!tab) return interrupted("closed");
          if (!tab.loading) break;
        }
        if (tab.loading || !/^https?:/.test(tab.url))
          return interrupted("interrupted");
        const next = await inspect();
        retry = reason === next;
        reason = next ?? undefined;
      }
      if (read && !invoked) result = await invoke(instanceId);
      const cleanUrl = new URL(tab.url);
      cleanUrl.search = "";
      cleanUrl.hash = "";
      cleanUrl.username = "";
      cleanUrl.password = "";
      const page = { instanceId, title: tab.title, url: cleanUrl.href };
      return {
        ...(read ? (result as object) : {}),
        ...page,
        takeover: "returned",
        operationPerformed: invoked || read,
        instruction:
          "User returned control. Verify the intended page and task state before continuing. Do not repeat previous actions.",
      };
    } finally {
      release(safeToProceed);
      if (this.active.get(key) === current) this.active.delete(key);
    }
  }
}
