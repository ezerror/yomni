import React, {
  StrictMode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { UiProvider } from "@anypal/ui";
import "@anypal/ui/styles.css";
import {
  PageTransition,
  usePagePreparation,
  usePageVisibility,
} from "../../../../packages/ui-runtime/src/page-transition";

type GateState = { status: "pending" | "ready" | "failed"; error?: Error };
function gate() {
  let state: GateState = { status: "pending" };
  const listeners = new Set<() => void>();
  let complete!: () => void;
  const promise = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const update = (next: GateState) => {
    state = next;
    if (next.status !== "pending") complete();
    for (const listener of listeners) listener();
  };
  return {
    promise,
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ready: () => update({ status: "ready" }),
    fail: () =>
      update({
        status: "failed",
        error: new Error("Fixture preparation failed"),
      }),
  };
}

const gates = {
  pending: gate(),
  suspense: gate(),
  outer: gate(),
  inner: gate(),
  a: gate(),
  b: gate(),
  failure: gate(),
};
const metrics = {
  mounts: {} as Record<string, number>,
  unmounts: {} as Record<string, number>,
  visible: [] as string[],
};
const renderFault = (() => {
  let broken = false;
  const listeners = new Set<() => void>();
  return {
    snapshot: () => broken,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(value: boolean) {
      broken = value;
      for (const listener of listeners) listener();
    },
  };
})();

function useGate(value: ReturnType<typeof gate>) {
  return useSyncExternalStore(value.subscribe, value.snapshot);
}
function Panel({
  id,
  scope,
  children,
}: React.PropsWithChildren<{ id: string; scope: string }>) {
  const visible = usePageVisibility();
  useEffect(() => {
    const key = `${scope}/${id}`;
    metrics.mounts[key] = (metrics.mounts[key] ?? 0) + 1;
    return () => {
      metrics.unmounts[key] = (metrics.unmounts[key] ?? 0) + 1;
    };
  }, [id, scope]);
  return (
    <section
      className="fixture-panel"
      data-panel={id}
      data-scope={scope}
      data-visible={String(visible)}
    >
      <h1>{id} page</h1>
      <label>
        {id} draft
        <input aria-label={`${id} draft`} defaultValue={`Draft for ${id}`} />
      </label>
      {children}
    </section>
  );
}
function DeferredPanel({
  id,
  scope,
}: {
  id: "pending" | "a" | "b" | "failure";
  scope: string;
}) {
  const state = useGate(gates[id]);
  usePagePreparation(state.status === "pending", state.error);
  return (
    <Panel id={id} scope={scope}>
      <p>{state.status}</p>
    </Panel>
  );
}
function SuspendedPanel({ scope }: { scope: string }) {
  const state = useGate(gates.suspense);
  if (state.status === "pending") throw gates.suspense.promise;
  if (state.error) throw state.error;
  return <Panel id="suspense" scope={scope} />;
}
function NestedLoader() {
  const state = useGate(gates.inner);
  usePagePreparation(state.status === "pending", state.error);
  return (
    <p data-nested-inner>
      {state.status === "ready" ? "Inner ready" : "Inner loading"}
    </p>
  );
}
function NestedPanel({ scope }: { scope: string }) {
  const state = useGate(gates.outer);
  usePagePreparation(state.status === "pending", state.error);
  return (
    <Panel id="nested" scope={scope}>
      {state.status === "ready" ? <NestedLoader /> : <p>Outer loading</p>}
    </Panel>
  );
}
function ThrowingPanel({ scope }: { scope: string }) {
  const broken = useSyncExternalStore(
    renderFault.subscribe,
    renderFault.snapshot,
  );
  if (broken) throw new Error("Fixture visible render failed");
  return <Panel id="throwing" scope={scope} />;
}

function Fixture() {
  const [page, setPage] = useState("old");
  const [scope, setScope] = useState("one");
  const [visible, setVisible] = useState("");
  const [theme, setTheme] = useState<"light" | "dark">(
    new URLSearchParams(location.search).get("theme") === "dark"
      ? "dark"
      : "light",
  );
  const content =
    page === "old" ? (
      <Panel id="old" scope={scope} />
    ) : page === "suspense" ? (
      <SuspendedPanel scope={scope} />
    ) : page === "nested" ? (
      <NestedPanel scope={scope} />
    ) : page === "throwing" ? (
      <ThrowingPanel scope={scope} />
    ) : (
      <DeferredPanel
        id={page as "pending" | "a" | "b" | "failure"}
        scope={scope}
      />
    );
  return (
    <UiProvider theme={theme} density="compact">
      <div className="fixture" data-theme={theme}>
        <nav aria-label="Fixture navigation">
          {[
            "old",
            "pending",
            "suspense",
            "nested",
            "a",
            "b",
            "failure",
            "throwing",
          ].map((id) => (
            <button key={id} onClick={() => setPage(id)}>
              Open {id}
            </button>
          ))}
          <button
            onClick={() =>
              setScope((value) => (value === "one" ? "two" : "one"))
            }
          >
            Switch scope
          </button>
          <button
            onClick={() =>
              setTheme((value) => (value === "light" ? "dark" : "light"))
            }
          >
            Theme
          </button>
        </nav>
        <nav aria-label="Fixture loader controls">
          {Object.entries(gates).map(([id, value]) => (
            <button key={id} onClick={value.ready}>
              Resolve {id}
            </button>
          ))}
          <button onClick={gates.failure.fail}>Fail preparation</button>
          <button onClick={() => renderFault.set(true)}>Throw visible</button>
          <button onClick={() => renderFault.set(false)}>
            Clear render fault
          </button>
        </nav>
        <p data-current>
          Requested {page}; visible {visible}; scope {scope}
        </p>
        <div className="fixture-stage">
          <PageTransition
            pageKey={page}
            scopeKey={scope}
            onVisibleChange={(key) => {
              metrics.visible.push(`${scope}/${key}`);
              setVisible(key);
            }}
          >
            {content}
          </PageTransition>
        </div>
      </div>
    </UiProvider>
  );
}

declare global {
  interface Window {
    pageTransitionFixture: { snapshot(): typeof metrics };
  }
}
window.pageTransitionFixture = { snapshot: () => structuredClone(metrics) };
const i18n = createInstance();
await i18n.init({
  lng: "en",
  fallbackLng: "en",
  resources: { en: { translation: {} } },
});
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <Fixture />
    </I18nextProvider>
  </StrictMode>,
);
