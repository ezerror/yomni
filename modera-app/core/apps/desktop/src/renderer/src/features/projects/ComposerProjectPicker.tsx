import { useRef, useState } from "react";
import { Check, ChevronDown, Folder, Plus } from "lucide-react";
import { PopoverMorph } from "@modera/ui";
import type { ProjectSnapshot } from "@modera/contracts";
import { useTranslation } from "react-i18next";
import { projectApi } from "../../app/project-api";
import "./projects.css";

/** Shares the sidebar's project state and selection operation. */
export function ComposerProjectPicker({ snapshot, busy, perform }: {
  snapshot: ProjectSnapshot;
  busy: boolean;
  perform: (action: () => Promise<void>) => Promise<void>;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = snapshot.items.find(project => project.id === snapshot.activeId);
  return <div className="composer-project-picker">
    <button ref={trigger} type="button" className="composer-project-trigger"
      disabled={busy} aria-label={t("project.title")} aria-haspopup="dialog"
      aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <Folder size={17} /><span>{active?.name ?? t("project.title")}</span><ChevronDown size={14} />
    </button>
    <PopoverMorph open={open} onOpenChange={setOpen} anchor={trigger.current} align="start" className="composer-project-popover">
      <div role="dialog" aria-label={t("project.title")} className="composer-project-options">
        {snapshot.items.map(project => <button key={project.id} type="button" disabled={busy}
          aria-pressed={project.id === snapshot.activeId} onClick={() => {
            setOpen(false);
            trigger.current?.focus();
            if (project.id !== snapshot.activeId) void perform(() => projectApi.select(project.id));
          }}>
          <Folder size={16} /><span>{project.name}</span>
          {project.id === snapshot.activeId && <Check size={16} />}
        </button>)}
        <hr className="composer-project-divider" />
        <button type="button" disabled={busy} onClick={() => {
          setOpen(false);
          trigger.current?.focus();
          void perform(() => window.modera.projects.importDirectory());
        }}>
          <Plus size={16} /><span>{t("project.add")}</span>
        </button>
      </div>
    </PopoverMorph>
  </div>;
}
