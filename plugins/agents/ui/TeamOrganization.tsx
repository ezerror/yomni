import { useLayoutEffect, useRef } from "react";
import { Select, SettingsEditorSection } from "@yomni/ui";
import { Bot, CornerDownRight, Users } from "@yomni/ui/icons";
import {
  availableManagers,
  pruneReportsTo,
  type AgentReportingEdge,
} from "../shared/organization.ts";
import { agentText } from "../src/localization.ts";
import "./team-organization.css";

const coordinator = "team-coordinator";
const memberValue = (id: string) => `member:${id}`;

export function TeamOrganization({
  name,
  members,
  memberOptions,
  reportsTo,
  locale,
  disabled,
  onChange,
}: {
  name: string;
  members: readonly string[];
  memberOptions: readonly { value: string; label: string }[];
  reportsTo?: readonly AgentReportingEdge[] | undefined;
  locale: string;
  disabled: boolean;
  onChange(reportsTo: AgentReportingEdge[]): void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const focusMember = useRef<string>(null);
  useLayoutEffect(() => {
    if (!focusMember.current) return;
    const rows = list.current?.querySelectorAll<HTMLElement>(
      "[data-agent-org-member]",
    );
    const row = Array.from(rows ?? []).find(
      (item) => item.dataset.agentOrgMember === focusMember.current,
    );
    focusMember.current = null;
    row
      ?.querySelector<HTMLElement>("[role='combobox']")
      ?.focus({ preventScroll: true });
  }, [reportsTo]);

  if (!members.length) return null;
  const t = (english: string) => agentText(locale, english);
  const activeNames = new Map(
    memberOptions.map(({ value, label }) => [value, label]),
  );
  const activeMembers = members.filter((id) => activeNames.has(id));
  const edges = pruneReportsTo(members, reportsTo ?? []);
  const managers = new Map(
    edges.map(({ memberId, managerId }) => [memberId, managerId]),
  );
  const directReports = new Map<string | undefined, string[]>();
  for (const id of members) {
    const manager = managers.get(id);
    const siblings = directReports.get(manager) ?? [];
    siblings.push(id);
    directReports.set(manager, siblings);
  }
  const memberName = (id: string) =>
    activeNames.get(id) ?? t("Unavailable member (remove or restore it)");

  function changeManager(
    memberId: string,
    value: string,
    choices: readonly string[],
  ) {
    const managerId = choices.find((id) => memberValue(id) === value);
    if (!managerId && value !== coordinator) return;
    if (managers.get(memberId) === managerId) return;
    const next = edges.filter((edge) => edge.memberId !== memberId);
    if (managerId) next.push({ memberId, managerId });
    // Let the open Select close before moving its trigger to a different branch.
    requestAnimationFrame(() => {
      focusMember.current = memberId;
      onChange(next);
    });
  }

  function renderReports(manager: string | undefined, depth: number) {
    const children = directReports.get(manager);
    if (!children?.length) return null;
    return (
      <ul className="yomni-team-org-branch">
        {children.map((id) => {
          const label = memberName(id);
          const current = managers.get(id);
          const choices = availableManagers(members, edges, id).filter(
            (candidate) => activeMembers.includes(candidate),
          );
          const managerLabel = locale.startsWith("zh")
            ? `${t("Reports to")}：${label}`
            : `${t("Reports to")}: ${label}`;
          return (
            <li key={id} data-agent-org-member={id}>
              <div
                className="yomni-team-org-row"
                style={{
                  paddingInlineStart: `calc(var(--team-org-indent) * ${Math.min(depth, 4)})`,
                }}
              >
                <span className="yomni-team-org-name">
                  {depth > 0 ? (
                    <CornerDownRight size={14} aria-hidden />
                  ) : (
                    <Bot size={14} aria-hidden />
                  )}
                  <span>{label}</span>
                </span>
                <Select
                  label={managerLabel}
                  value={current ? memberValue(current) : coordinator}
                  disabled={disabled}
                  options={[
                    { value: coordinator, label: t("Team coordinator") },
                    ...choices.map((candidate) => ({
                      value: memberValue(candidate),
                      label: memberName(candidate),
                    })),
                    ...(current && !choices.includes(current)
                      ? [
                          {
                            value: memberValue(current),
                            label: memberName(current),
                            disabled: true,
                          },
                        ]
                      : []),
                  ]}
                  onValueChange={(value) => changeManager(id, value, choices)}
                />
              </div>
              {renderReports(id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <SettingsEditorSection title={t("Organization")}>
      <ul
        className="yomni-team-org"
        aria-label={t("Reporting structure")}
        ref={list}
      >
        <li>
          <div className="yomni-team-org-row yomni-team-org-root">
            <span className="yomni-team-org-name">
              <Users size={15} aria-hidden />
              <strong>{name}</strong>
            </span>
            <span className="yomni-team-org-column">{t("Reports to")}</span>
          </div>
          {renderReports(undefined, 0)}
        </li>
      </ul>
    </SettingsEditorSection>
  );
}
