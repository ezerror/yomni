import type { InteractionRecord } from "@yomni/contracts";
interface PresenterApi {
  list(): Promise<InteractionRecord[]>;
  respond(id: string, value: boolean | string | null): Promise<void>;
  action(id: string, action: string): Promise<void>;
  onChanged(listener: () => void): () => void;
}
function installStyles(root: HTMLElement, options: { dialogStyles?: string }) {
  const style = document.createElement("style");
  style.textContent = `[data-yomni-interactions]{position:fixed;inset:0;pointer-events:none;z-index:2147483600;color:var(--text,var(--yomni-ink,#333));font:13px system-ui}[data-yomni-interactions] .yomni-notices{position:absolute;right:16px;bottom:16px;display:grid;gap:8px;max-width:min(420px,calc(100vw - 32px));max-height:45vh;overflow:auto}[data-yomni-interactions] .yomni-notices.messages{top:16px;bottom:auto}[data-yomni-interactions] section,[data-yomni-interactions] details{pointer-events:auto;border:1px solid var(--border,var(--yomni-line,#8886));background:var(--surface,var(--yomni-card,#fff));border-radius:8px;padding:12px;box-shadow:0 3px 14px #0002;overflow-wrap:anywhere}[data-yomni-interactions] button,[data-yomni-interactions] input{font:inherit;color:inherit;background:transparent;border:1px solid var(--border,var(--yomni-line,#8886));border-radius:5px;padding:5px 10px}[data-yomni-interactions] section[data-level="error"],[data-yomni-interactions] button[data-tone="danger"]{border-color:var(--danger,var(--yomni-danger,#b42318))}[data-yomni-interactions] section[data-level="warning"]{border-color:var(--warning,#b7791f)}[data-yomni-interactions] section[data-level="success"]{border-color:var(--success,var(--yomni-success,#19834a))}[data-yomni-interactions] button{cursor:pointer;margin-inline-end:6px}[data-yomni-interactions] p{margin:6px 0 10px;white-space:pre-wrap}[data-yomni-interactions] small{opacity:.65}[data-yomni-interactions] dialog{pointer-events:auto;color:inherit;background:var(--surface,var(--yomni-card,#fff));border:1px solid var(--border,var(--yomni-line,#8886));border-radius:12px;padding:24px;width:min(420px,calc(100vw - 80px))}[data-yomni-interactions] dialog::backdrop{background:#0006}[data-yomni-interactions] h2{font-size:18px}[data-yomni-interactions] footer{display:flex;justify-content:end;margin-top:20px}[data-yomni-interactions] label{display:grid;gap:6px}` +
    `[data-yomni-interactions] .yomni-notices:not(.messages){right:12px;bottom:12px}[data-yomni-interactions] section[data-kind="toast"]{border:0;border-radius:7px;padding:8px 12px;background:var(--text,var(--yomni-ink,#222));color:var(--bg,var(--yomni-page,#fff));box-shadow:0 4px 18px #0003;font-size:12px}[data-yomni-interactions] section[data-kind="toast"] p{margin:0}` +
    `
[data-yomni-interactions] .yomni-notices:not(.messages){right:4px;bottom:4px}
[data-yomni-interactions] .yomni-toast-wrap{position:relative;padding:8px;pointer-events:auto}
[data-yomni-interactions] button.yomni-toast-close,[data-yomni-interactions] button.yomni-toast-close:hover,[data-yomni-interactions] button.yomni-toast-close:active{position:absolute;top:14px;left:14px;width:20px;height:20px;padding:0;margin:0;display:grid;place-items:center;border-radius:50%;border:0;background:var(--text,var(--yomni-ink,#171717));color:var(--bg,var(--yomni-page,#fff));opacity:0;pointer-events:none}
[data-yomni-interactions] .yomni-toast-wrap:hover .yomni-toast-close,[data-yomni-interactions] .yomni-toast-wrap:focus-within .yomni-toast-close{opacity:1;pointer-events:auto}
[data-yomni-interactions] .yomni-toast-close:focus-visible{outline:2px solid currentColor;outline-offset:2px}
` +
    (options.dialogStyles ?? "") +
    `[data-yomni-interactions] :focus:not(#yomni-focus-reset#yomni-focus-reset#yomni-focus-reset){outline:none!important}`;
  root.prepend(style);
}

/** Small DOM presenter shared by host and HTML pages; no React or plugin code is required. */
export function mountPublicInteractions(
  api: PresenterApi,
  container: HTMLElement | ShadowRoot = document.body,
  options: { dialogStyles?: string; locale?: () => string } = {},
): () => void {
  const root = document.createElement("div");
  root.setAttribute("data-yomni-interactions", "");
  container.append(root);
  root.style.position = container === document.body ? "fixed" : "absolute";
  let styled = false;
  const notices = document.createElement("div");
  notices.className = "yomni-notices";
  notices.setAttribute("aria-live", "polite");
  root.append(notices);
  const messages = document.createElement("div");
  messages.className = "yomni-notices messages";
  root.append(messages);
  let alive = true,
    sequence = 0,
    selected = "",
    modal: HTMLDialogElement | undefined;
  const safe = (operation: Promise<unknown>) =>
    void operation.catch(() => {
      const error = document.createElement("p");
      error.setAttribute("role", "alert");
      error.textContent = "操作失败，请重试";
      (modal ?? messages).append(error);
    });
  const button = (label: string, run: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = run;
    return b;
  };
  const card = (item: InteractionRecord) => {
    const section = document.createElement("section");
    section.dataset.kind = item.kind;
    section.dataset.level = item.level ?? "info";
    section.setAttribute("role", item.level === "error" ? "alert" : "status");
    const text = document.createElement("p");
    text.textContent = item.text;
    if (item.kind === "message") {
      const source = document.createElement("small");
      source.textContent = item.source;
      section.append(source);
    }
    section.append(text);
    for (const a of item.actions ?? [])
      section.append(button(a.title, () => safe(api.action(item.id, a.id))));
    if (item.kind === "message")
      section.append(button("关闭", () => safe(api.respond(item.id, null))));
    if (item.kind === "toast") {
      const wrapper = document.createElement("div");
      wrapper.className = "yomni-toast-wrap";
      const close = button("×", () => safe(api.respond(item.id, null)));
      close.className = "yomni-toast-close";
      close.textContent = "";
      const icon = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "svg",
      );
      icon.setAttribute("width", "13");
      icon.setAttribute("height", "13");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path",
      );
      path.setAttribute("d", "M18 6 6 18M6 6l12 12");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "2");
      path.setAttribute("stroke-linecap", "round");
      icon.append(path);
      close.append(icon);
      close.setAttribute("aria-label", "关闭提示");
      wrapper.append(section, close);
      return wrapper;
    }
    return section;
  };
  const refresh = async () => {
    if (!alive) return;
    const version = ++sequence;
    try {
      const items = await api.list();
      if (!alive || version !== sequence) return;
      // Most panels never present an interaction. Keep the live region in
      // place, but parse the stylesheet only when there is something to show.
      if (!styled) {
        if (!items.length) return;
        installStyles(root, options);
        styled = true;
      }
      notices.replaceChildren(
        ...items.filter((i) => i.kind === "toast").map(card),
      );
      const ms = items.filter((i) => i.kind === "message");
      messages.replaceChildren(...ms.slice(0, 5).map(card));
      if (ms.length > 5) {
        const more = document.createElement("details"),
          summary = document.createElement("summary");
        summary.textContent = `更多信息（${ms.length - 5}）`;
        more.append(summary, ...ms.slice(5).map(card));
        messages.append(more);
      }
      const next = items.find((i) =>
        ["alert", "confirm", "prompt", "approval"].includes(i.kind),
      );
      if (next?.id === selected) return;
      modal?.close();
      modal?.remove();
      modal = undefined;
      selected = next?.id ?? "";
      if (!next) return;
      const item = next,
        d = document.createElement("dialog"),
        form = document.createElement("form"),
        title = document.createElement("h2"),
        body = document.createElement("p");
      d.className = "yomni-dialog";
      const english = (
        options.locale?.() ||
        document.documentElement.lang ||
        navigator.language
      ).startsWith("en");
      title.textContent = item.title ?? "";
      title.id = "yomni-public-title";
      d.setAttribute("aria-labelledby", title.id);
      body.textContent = item.text;
      body.id = "yomni-public-content";
      if (item.text) d.setAttribute("aria-describedby", body.id);
      const heading = document.createElement("header");
      heading.className = "yomni-dialog-heading";
      const headingCopy = document.createElement("div");
      headingCopy.className = "yomni-dialog-heading-copy";
      headingCopy.append(title);
      if (item.description) {
        const description = document.createElement("p");
        description.className = "yomni-dialog-description";
        description.id = "yomni-public-description";
        description.textContent = item.description;
        headingCopy.append(description);
        d.setAttribute(
          "aria-describedby",
          `${description.id}${item.text ? ` ${body.id}` : ""}`,
        );
      }
      const iconBox = document.createElement("span");
      iconBox.className = "yomni-dialog-icon";
      const icon = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "svg",
      );
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("width", "16");
      icon.setAttribute("height", "16");
      icon.setAttribute("aria-hidden", "true");
      const outline = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path",
      );
      outline.setAttribute(
        "d",
        item.kind === "approval"
          ? "M15 3a6 6 0 0 0-5.6 8.2L3 17.6V21h3.4v-3.4H10v-3.4l1.8-1.8A6 6 0 1 0 15 3ZM16 7h.01"
          : "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.01",
      );
      outline.setAttribute("fill", "none");
      outline.setAttribute("stroke", "currentColor");
      outline.setAttribute("stroke-width", "1.5");
      outline.setAttribute("stroke-linecap", "round");
      icon.append(outline);
      iconBox.append(icon);
      heading.append(iconBox, headingCopy);
      form.append(heading);
      if (item.text) form.append(body);
      let input: HTMLInputElement | undefined;
      if (item.kind === "prompt") {
        const label = document.createElement("label");
        label.textContent = item.label ?? "";
        input = document.createElement("input");
        input.value = item.initialValue ?? "";
        input.maxLength = 4000;
        label.append(input);
        form.append(label);
      }
      const footer = document.createElement("footer");
      if (item.kind !== "alert" && item.kind !== "approval")
        footer.append(
          button(english ? "Cancel" : "取消", () =>
            safe(api.respond(item.id, null)),
          ),
        );
      const ok = document.createElement("button");
      ok.type = "submit";
      if (item.tone) ok.dataset.tone = item.tone;
      ok.textContent = item.confirmText ?? (english ? "OK" : "确定");
      if (item.kind === "approval") {
        for (const choice of item.choices ?? []) {
          const action = button(choice.title, () =>
            safe(api.respond(item.id, choice.id)),
          );
          // Emphasize the temporary grant without encouraging persistent access.
          if (choice.id === "once") action.dataset.variant = "primary";
          footer.append(action);
        }
      } else footer.append(ok);
      form.append(footer);
      form.onsubmit = (e) => {
        e.preventDefault();
        if (item.kind !== "approval")
          safe(
            api.respond(item.id, item.kind === "prompt" ? input!.value : true),
          );
      };
      d.oncancel = (e) => {
        e.preventDefault();
        safe(api.respond(item.id, null));
      };
      d.append(form);
      root.append(d);
      modal = d;
      d.showModal();
      (item.kind === "approval"
        ? footer.querySelector("button")
        : (input ??
          (item.tone === "danger" ? footer.querySelector("button") : ok))
      )?.focus();
    } catch {
      /* Source revocation removes authority; do not display stale data. */ if (
        alive
      ) {
        notices.replaceChildren();
        messages.replaceChildren();
        modal?.close();
        modal?.remove();
        modal = undefined;
        selected = "";
      }
    }
  };
  const off = api.onChanged(() => void refresh());
  window.addEventListener("focus", refresh);
  void refresh();
  return () => {
    alive = false;
    ++sequence;
    off();
    window.removeEventListener("focus", refresh);
    modal?.close();
    root.remove();
  };
}
