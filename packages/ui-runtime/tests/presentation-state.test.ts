import { expect, it } from "vitest";
import { retainPresentation } from "../src/features/plugin-ui/presentation-state";

it("shares only a panel's own presentation state until its last port closes", () => {
  const windowKey = {};
  const scope = { account: "one", owner: "owner", id: "panel", revision: 1, projectId: "project", sessionId: "chat" };
  const card = retainPresentation(windowKey, scope);
  const panel = retainPresentation(windowKey, { ...scope });
  card.values.set("selection", "file");
  expect(panel.values.get("selection")).toBe("file");
  for (const key of Object.keys(scope)) {
    const other = retainPresentation(windowKey, { ...scope, [key]: key === "revision" ? 2 : "other" });
    expect(other.values.has("selection")).toBe(false);
    other.release();
  }
  expect(retainPresentation({}, scope).values.size).toBe(0);
  panel.release();
  panel.release();
  const reopened = retainPresentation(windowKey, scope);
  expect(reopened.values.get("selection")).toBe("file");
  reopened.release();
  card.release();
  expect(retainPresentation(windowKey, scope).values.size).toBe(0);
});
