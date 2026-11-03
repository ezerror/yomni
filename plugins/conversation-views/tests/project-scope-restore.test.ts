import { beforeEach, expect, it, vi } from "vitest";
import type { ProjectSnapshot } from "@anypal/contracts";

const hooks = vi.hoisted(() => ({
  cursor: 0,
  refs: [] as { current: unknown }[],
  effects: [] as (() => void)[],
}));
vi.mock("react", () => ({
  useRef(initial: unknown) {
    return (hooks.refs[hooks.cursor++] ??= { current: initial });
  },
  useEffect(effect: () => void) {
    hooks.effects.push(effect);
  },
}));
import { useProjectScopeRestore } from "../ui/app/use-project-scope-restore";

beforeEach(() => {
  hooks.refs = [];
});
const empty: ProjectSnapshot = { activeId: "independent", items: [] };
function render(input: Parameters<typeof useProjectScopeRestore>[0]) {
  hooks.cursor = 0;
  hooks.effects = [];
  useProjectScopeRestore(input);
  for (const effect of hooks.effects) effect();
}

it("preserves saved project navigation until the first real catalog arrives", () => {
  const changeScope = vi.fn(async () => true);
  const input = { snapshot: empty, scope: "saved", busy: false, changeScope };
  render({ ...input, ready: false });
  render({ ...input, ready: false });
  expect(changeScope).not.toHaveBeenCalled();
  const snapshot = {
    activeId: "another",
    items: [{ id: "saved", name: "Saved" }],
  } as ProjectSnapshot;
  render({ ...input, snapshot, ready: true });
  expect(changeScope.mock.calls).toEqual([["saved"]]);
});

it("repairs a missing project only after the catalog or absent-provider fallback resolves", () => {
  const changeScope = vi.fn(async () => true);
  const input = { snapshot: empty, scope: "removed", busy: false, changeScope };
  render({ ...input, ready: false });
  expect(changeScope).not.toHaveBeenCalled();
  render({ ...input, ready: true });
  expect(changeScope.mock.calls).toEqual([["recent"]]);
});

it("retains the active project when the saved navigation is the recent list", () => {
  const changeScope = vi.fn(async () => true);
  render({
    ready: true,
    snapshot: { activeId: "saved", items: [] },
    scope: "recent",
    busy: false,
    changeScope,
  });
  expect(changeScope).not.toHaveBeenCalled();
});
