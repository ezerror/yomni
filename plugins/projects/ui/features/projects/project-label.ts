import type { ProjectSnapshot } from "@anypal/contracts";
import type { TFunction } from "i18next";

export function projectLabel(
  project: ProjectSnapshot["items"][number],
  t: TFunction,
): string {
  return project.id === "default" && project.name === "Default"
    ? t("project.default")
    : project.name;
}
