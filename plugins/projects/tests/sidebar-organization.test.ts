import { expect, it } from "vitest";
import {
  createProjectSection,
  defaultOrganization,
  moveProject,
  orderedProjects,
  parseOrganization,
} from "../ui/app/sidebar-organization";
import { projectDropIntent } from "../ui/app/sidebar-drag";

it("keeps the position of contributed sections across restart without treating them as project folders", () => {
  const section = "workspace:example.research";
  const saved = parseOrganization(JSON.stringify({
    ...defaultOrganization,
    sectionOrder: ["projects", section, "recent"],
    projectSections: { a: section },
  }));
  expect(saved.sectionOrder).toEqual(["projects", section, "recent", "pinned"]);
  expect(saved.projectSections).toEqual({});
});

it("keeps all projects and changes section membership when reordering across sections", () => {
  const ids = ["a", "b", "c", "d", "new"];
  const grouped = createProjectSection(
    defaultOrganization,
    "section-work",
    " Work ",
    ["a", "b"],
  );
  expect(grouped.sections).toEqual([{ id: "section-work", name: "Work" }]);
  expect(grouped.sectionOrder).toEqual([
    "pinned",
    "projects",
    "section-work",
    "recent",
  ]);
  const moved = moveProject(grouped, ids, "c", "a", "before");
  expect(moved.projectSections.c).toBe("section-work");
  expect(moved.projectOrder).toEqual(["c", "a", "b", "d", "new"]);
  expect(
    moveProject(moved, ids, "a", "d", "after").projectSections.a,
  ).toBeUndefined();
  expect(orderedProjects(ids, ["removed", "d", "b"])).toEqual([
    "d",
    "b",
    "a",
    "c",
    "new",
  ]);
  expect(moveProject(moved, ids, "missing", "a", "before")).toBe(moved);
  expect(createProjectSection(grouped, "section-empty", "  ", ["a", "b"])).toBe(
    grouped,
  );
  expect(grouped.projectSections.c).toBeUndefined();
});

it("restores valid organization and recovers missing built-ins and stale memberships", () => {
  expect(parseOrganization("not-json")).toEqual(defaultOrganization);
  const saved = createProjectSection(
    defaultOrganization,
    "section-work",
    "Work",
    ["a", "b"],
  );
  expect(parseOrganization(JSON.stringify(saved))).toEqual(saved);
  expect(
    parseOrganization(
      JSON.stringify({
        ...saved,
        sectionOrder: ["recent", "recent", "unknown"],
        projectSections: { a: "missing", b: "section-work" },
      }),
    ),
  ).toMatchObject({
    sectionOrder: ["recent", "pinned", "projects", "section-work"],
    projectSections: { b: "section-work" },
  });
});

it("reserves the middle of a project row for grouping and its edges for insertion", () => {
  const rect = { top: 100, height: 40 };
  expect(projectDropIntent(105, rect)).toBe("before");
  expect(projectDropIntent(120, rect)).toBe("group");
  expect(projectDropIntent(135, rect)).toBe("after");
});
