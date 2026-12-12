import { useSyncExternalStore } from "react";
import { insertSidebarEntry, type SidebarDropEdge } from "./sidebar-drag";

export interface SidebarOrganization {
  sections: { id: string; name: string }[];
  sectionOrder: string[];
  projectOrder: string[];
  projectSections: Record<string, string>;
}

export const defaultOrganization: SidebarOrganization = {
  sections: [],
  sectionOrder: ["pinned", "projects", "recent"],
  projectOrder: [],
  projectSections: {},
};
const key = "yomni.sidebar.organization";
const changeEvent = "yomni.sidebar-organization";

export function parseOrganization(raw: string | null): SidebarOrganization {
  try {
    const value = JSON.parse(raw ?? "null");
    if (!value || !Array.isArray(value.sections)) return defaultOrganization;
    const sections = value.sections.filter(
      (entry: { id?: unknown; name?: unknown }) =>
        entry &&
        typeof entry.id === "string" &&
        entry.id.startsWith("section-") &&
        typeof entry.name === "string" &&
        entry.name.trim(),
    ) as SidebarOrganization["sections"];
    const allowed = [
      ...defaultOrganization.sectionOrder,
      ...sections.map((s) => s.id),
    ];
    const strings = (input: unknown): string[] =>
      Array.isArray(input)
        ? [
            ...new Set(
              input.filter((id): id is string => typeof id === "string"),
            ),
          ]
        : [];
    return {
      sections,
      sectionOrder: [
        ...new Set([
          ...strings(value.sectionOrder).filter(
            (id) => allowed.includes(id) || id.startsWith("workspace:"),
          ),
          ...allowed,
        ]),
      ],
      projectOrder: strings(value.projectOrder),
      projectSections: Object.fromEntries(
        Object.entries(value.projectSections ?? {}).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === "string" &&
            sections.some((section) => section.id === entry[1]),
        ),
      ),
    };
  } catch {
    return defaultOrganization;
  }
}

export function orderedProjects(
  ids: readonly string[],
  order: readonly string[],
): string[] {
  return [
    ...order.filter((id) => ids.includes(id)),
    ...ids.filter((id) => !order.includes(id)),
  ];
}

export function moveProject(
  state: SidebarOrganization,
  ids: readonly string[],
  source: string,
  target: string,
  edge: SidebarDropEdge,
): SidebarOrganization {
  if (source === target || !ids.includes(source) || !ids.includes(target))
    return state;
  const projectSections = { ...state.projectSections };
  const section = projectSections[target];
  if (section) projectSections[source] = section;
  else delete projectSections[source];
  return {
    ...state,
    projectSections,
    projectOrder: insertSidebarEntry(
      orderedProjects(ids, state.projectOrder),
      source,
      target,
      edge,
    ),
  };
}

export function createProjectSection(
  state: SidebarOrganization,
  id: string,
  name: string,
  projects: readonly string[],
): SidebarOrganization {
  if (!name.trim() || projects.length < 2) return state;
  const sectionOrder = [...state.sectionOrder];
  sectionOrder.splice(sectionOrder.indexOf("projects") + 1, 0, id);
  return {
    ...state,
    sections: [...state.sections, { id, name: name.trim() }],
    sectionOrder,
    projectSections: {
      ...state.projectSections,
      ...Object.fromEntries(projects.map((project) => [project, id])),
    },
  };
}

export function updateOrganization(
  update: (state: SidebarOrganization) => SidebarOrganization,
): void {
  const next = update(parseOrganization(localStorage.getItem(key)));
  localStorage.setItem(key, JSON.stringify(next));
  window.dispatchEvent(new Event(changeEvent));
}

function subscribe(listener: () => void): () => void {
  window.addEventListener(changeEvent, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(changeEvent, listener);
    window.removeEventListener("storage", listener);
  };
}

export function useSidebarOrganization(): SidebarOrganization {
  const raw = useSyncExternalStore(subscribe, () => localStorage.getItem(key));
  return parseOrganization(raw);
}
