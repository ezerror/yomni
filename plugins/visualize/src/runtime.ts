import { stylesheet, markup, calendar, tweak } from "./runtime-kit.generated";

/** The same document is used by inline rendering and screenshot verification. */
export const VISUALIZATION_CDN =
  "https://cdnjs.cloudflare.com https://esm.sh https://cdn.jsdelivr.net https://unpkg.com https://fonts.googleapis.com https://fonts.gstatic.com https://fonts.bunny.net";
export const VISUALIZATION_CSP = `default-src 'none'; script-src 'unsafe-inline' ${VISUALIZATION_CDN}; style-src 'unsafe-inline' ${VISUALIZATION_CDN}; img-src data: blob: ${VISUALIZATION_CDN}; font-src data: ${VISUALIZATION_CDN}; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-forms`;

export interface VisualizationTheme {
  appearance: "light" | "dark";
  variables: Record<string, string>;
}
export function visualizationTheme(
  appearance: "light" | "dark",
  tokens: Record<string, string> = {},
): VisualizationTheme {
  const dark = appearance === "dark";
  const token = (name: string, fallback: string) =>
    tokens[`--yomni-${name}`] || fallback;
  const ink = token("ink", dark ? "#ecedf0" : "#191b20"),
    accent = token("accent", "#4141fd");
  const soft = token("soft", dark ? "#292b30" : "#f2f2f3"),
    line = token("line", dark ? "#44474e" : "#d9dbe0");
  const variables: Record<string, string> = {
    "--background": token("page", dark ? "#17191d" : "#ffffff"),
    "--foreground": ink,
    "--card": token("card", dark ? "#24262b" : "#f5f5f6"),
    "--card-foreground": ink,
    "--popover": token("control", dark ? "#24262b" : "#ffffff"),
    "--popover-foreground": ink,
    "--secondary": soft,
    "--secondary-foreground": ink,
    "--muted": soft,
    "--muted-foreground": token("muted", dark ? "#a6abb4" : "#656974"),
    "--border": line,
    "--input": line,
    "--primary": accent,
    "--primary-foreground": dark ? "#17191d" : "#ffffff",
    "--accent": `color-mix(in srgb, ${accent} 12%, transparent)`,
    "--accent-foreground": ink,
    "--ring": accent,
    "--destructive": token("danger", "#d93962"),
    "--success": token("success", "#19834a"),
    "--font-sans": token("font", '"Segoe UI", system-ui, sans-serif'),
    "--font-mono": "Consolas, monospace",
    "--font-size-base": "14px",
    "--radius": "10px",
    "--blue": dark ? "#7eb4f5" : "#2464b4",
    "--orange": accent,
    "--green": dark ? "#73c899" : "#28734b",
    "--red": dark ? "#f38d9e" : "#ba3c4e",
    "--purple": dark ? "#bca0e8" : "#7756a5",
    "--yellow": dark ? "#e3c36a" : "#906910",
  };
  [
    accent,
    variables["--blue"]!,
    variables["--green"]!,
    variables["--purple"]!,
    variables["--red"]!,
    variables["--yellow"]!,
  ].forEach((color, index) => {
    variables[`--viz-series-${index + 1}`] = color;
    variables[`--chart-${index + 1}`] = color;
  });
  return { appearance, variables };
}
export const visualizationDefaultTheme = visualizationTheme("light");

function bootstrap(
  channel: string,
  initialState: unknown,
  initialTheme: VisualizationTheme,
  preview: boolean,
) {
  // A chart can change its own observed height while redrawing an SVG. Deliver
  // its latest sizes once per animation frame, outside native resize delivery,
  // so that read/write layout does not recursively re-enter the same batch.
  const NativeResizeObserver = window.ResizeObserver;
  if (NativeResizeObserver) {
    window.ResizeObserver = class extends NativeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        if (typeof callback !== "function")
          throw new TypeError("ResizeObserver callback must be a function");
        const pending = new Map<Element, ResizeObserverEntry>();
        let frame = 0;
        const clear = () => {
          cancelAnimationFrame(frame);
          frame = 0;
          pending.clear();
        };
        super((entries) => {
          for (const entry of entries) pending.set(entry.target, entry);
          if (!frame)
            frame = requestAnimationFrame(() => {
              frame = 0;
              const latest = [...pending.values()];
              pending.clear();
              if (latest.length) callback.call(this, latest, this);
            });
        });
        const disconnect = this.disconnect.bind(this);
        this.disconnect = () => {
          clear();
          disconnect();
        };
        const unobserve = this.unobserve.bind(this);
        this.unobserve = (target) => {
          unobserve(target);
          pending.delete(target);
          if (!pending.size) clear();
        };
      }
    };
  }
  const feedback = {
    savedStates: 0,
    followUps: [] as unknown[],
    errors: [] as string[],
    layoutNotifications: 0,
    annotations: [] as unknown[],
  };
  if (preview)
    Object.defineProperty(window, "__yomniVisualizationPreview", {
      value: feedback,
    });
  const requests = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  let sequence = 0;
  const post = (type: string, value: unknown, id?: string) =>
    parent.postMessage({ channel, type, value, id }, "*");
  const request = (type: string, value: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (preview) {
        if (type === "state") feedback.savedStates++;
        if (type === "followup" && feedback.followUps.length < 8)
          feedback.followUps.push(value);
        if (type === "annotation") {
          const message = value as { annotationControls?: unknown };
          if (feedback.annotations.length < 256)
            feedback.annotations.push(value);
          resolve({ annotationControls: message.annotationControls });
          return;
        }
        resolve(null);
        return;
      }
      const id = String(++sequence);
      const timer = setTimeout(() => {
        requests.delete(id);
        reject(new Error("Host request expired"));
      }, 120_000);
      requests.set(id, { resolve, reject, timer });
      post(type, value, id);
    });
  let appliedTheme = "";
  const applyTheme = (theme: VisualizationTheme) => {
    const serialized = JSON.stringify(theme);
    if (serialized === appliedTheme) return;
    appliedTheme = serialized;
    document.documentElement.style.colorScheme = theme.appearance;
    document.documentElement.dataset.theme = theme.appearance;
    for (const [key, value] of Object.entries(theme.variables))
      if (/^--[\w-]+$/.test(key) && typeof value === "string")
        document.documentElement.style.setProperty(key, value);
  };
  const api = {
    widgetState: initialState,
    theme: initialTheme.appearance,
    locale: "en",
    displayMode: "inline",
    hostContext: {} as Record<string, unknown>,
    visualizationTheme: initialTheme.appearance,
    visualizationStyleVariables: initialTheme.variables,
    statePersistence: "host",
    stateModelContext: "none",
    callTool: (name: string, input: unknown) =>
      name === "__codex_visualization_annotations__"
        ? request("annotation", input)
        : Promise.reject(new Error("Unsupported visualization host tool")),
    setWidgetState: async (next: unknown) => {
      const candidate =
        typeof next === "function" ? next(api.widgetState) : next;
      if (
        !candidate ||
        typeof candidate !== "object" ||
        Array.isArray(candidate)
      )
        throw new TypeError("Widget state must be a JSON object");
      const serialized = JSON.stringify(candidate, (_key, value: unknown) => {
        if (
          typeof value === "undefined" ||
          typeof value === "function" ||
          typeof value === "symbol" ||
          (typeof value === "number" && !Number.isFinite(value))
        )
          throw new TypeError("Widget state must be a JSON object");
        return value;
      });
      const parsed: unknown = JSON.parse(serialized);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new TypeError("Widget state must be a JSON object");
      const state = {
        modelContent: null,
        privateContent: null,
        ...parsed,
      } as Record<string, unknown>;
      if (new TextEncoder().encode(JSON.stringify(state)).byteLength > 16384)
        throw new Error("Widget state exceeds 16 KiB");
      if (
        "imageIds" in state &&
        (!Array.isArray(state.imageIds) || state.imageIds.length !== 0)
      )
        throw new TypeError(
          "Visualization state does not support image attachments",
        );
      api.widgetState = state;
      globalsSnapshot.set("widgetState", JSON.stringify(state));
      document.dispatchEvent(
        new CustomEvent("openai:set_globals", {
          detail: { globals: { widgetState: state } },
          bubbles: true,
        }),
      );
      return request("state", state);
    },
    sendFollowUpMessage: (value: { prompt: string; title?: string }) =>
      request("followup", value),
    requestDisplayMode: (value: { mode: string }) => request("display", value),
  };
  Object.defineProperty(window, "openai", {
    value: api,
    configurable: false,
    writable: false,
  });
  const globalsSnapshot = new Map(
    Object.entries({
      theme: initialTheme,
      widgetState: initialState,
      locale: api.locale,
      displayMode: api.displayMode,
      hostContext: api.hostContext,
    }).map(([key, value]) => [key, JSON.stringify(value)]),
  );
  window.addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.channel !== channel) return;
    const { type, value, id, error } = event.data;
    if (type === "result" && typeof id === "string") {
      const pending = requests.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        requests.delete(id);
        if (error) pending.reject(new Error(String(error)));
        else pending.resolve(value);
      }
    }
    if (type === "globals" && value && typeof value === "object") {
      const changed: Record<string, unknown> = {};
      for (const [key, next] of Object.entries(value)) {
        const serialized = JSON.stringify(next);
        if (globalsSnapshot.has(key) && globalsSnapshot.get(key) === serialized)
          continue;
        globalsSnapshot.set(key, serialized);
        changed[key] = next;
      }
      if (!Object.keys(changed).length) return;
      if (changed.theme) {
        applyTheme(value.theme);
        api.theme = value.theme.appearance;
        api.visualizationTheme = api.theme;
        api.visualizationStyleVariables = value.theme.variables;
        changed.theme = api.theme;
      }
      if ("widgetState" in changed) api.widgetState = value.widgetState;
      if (changed.locale) api.locale = value.locale;
      if (changed.displayMode) api.displayMode = value.displayMode;
      if (changed.hostContext) api.hostContext = value.hostContext;
      document.dispatchEvent(
        new CustomEvent("openai:set_globals", {
          detail: { globals: changed },
          bubbles: true,
        }),
      );
    }
  });
  const reportError = (error: unknown) => {
    const message = String(error).slice(0, 2000);
    if (feedback.errors.length < 20) feedback.errors.push(message);
    post("error", message);
  };
  window.addEventListener("error", (event) => {
    // Native observation delivery can be deferred while layout converges. A
    // thrown Error with the same text is still a real script failure.
    if (
      !event.error &&
      /^(ResizeObserver loop completed with undelivered notifications\.|ResizeObserver loop limit exceeded)$/.test(
        event.message,
      )
    ) {
      feedback.layoutNotifications++;
      if (feedback.layoutNotifications <= 5)
        post("layout-notification", event.message);
      event.preventDefault();
      return;
    }
    reportError(event.message);
  });
  window.addEventListener("unhandledrejection", (event) =>
    reportError(event.reason),
  );
  applyTheme(initialTheme);
  window.addEventListener("DOMContentLoaded", () => {
    let scheduled = false,
      previous = 0;
    const measure = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        const body = document.body;
        const bounds = body.getBoundingClientRect();
        const marginBottom =
          parseFloat(getComputedStyle(body).marginBottom) || 0;
        const height = Math.min(
          20000,
          Math.max(
            80,
            Math.ceil(
              Math.max(
                bounds.bottom + marginBottom,
                bounds.top + body.scrollHeight,
              ),
            ),
          ),
        );
        if (height !== previous) {
          previous = height;
          post("height", height);
        }
      });
    };
    new ResizeObserver(measure).observe(document.body);
    new MutationObserver(measure).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    document.fonts.ready.then(measure).catch(() => {});
    measure();
    post("ready", null);
  });
  window.addEventListener("pagehide", () => {
    for (const item of requests.values()) {
      clearTimeout(item.timer);
      item.reject(new Error("Visualization closed"));
    }
    requests.clear();
  });
}

const json = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
const inlineScript = (source: string) =>
  `<script>${source.replace(/<\/script/gi, "<\\/script")}</script>`;
export function visualizationDocument(
  fragment: string,
  channel: string,
  state: unknown = null,
  theme = visualizationDefaultTheme,
  preview = false,
) {
  const kit = markup.replace(
    "<!--__INLINE_VISUALIZATION_FRAGMENT__-->",
    () => fragment,
  );
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${stylesheet}
  html,body{min-width:0}html>body{display:flow-root;overflow-wrap:anywhere}img,svg,canvas{max-width:100%}@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}
  </style><script>(${bootstrap.toString()})(${json(channel)},${json(state)},${json(theme)},${json(preview)});</script></head><body>${inlineScript(tweak)}${/\bviz-calendar\b/i.test(fragment) ? inlineScript(calendar) : ""}${kit}</body></html>`;
}
