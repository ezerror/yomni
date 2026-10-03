import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen, RotateCcw, Settings2 } from "lucide-react";
import { ChatToolbarButton, Dialog, DialogSection } from "@modera/ui";
import type { ConversationWorkspace, ModelProfile, ModelSelection } from "@modera/contracts";
import { ModelMenu } from "./ModelMenu";

interface Props {
  readonly profiles: readonly ModelProfile[];
  readonly selection: ModelSelection;
  readonly overridden: boolean;
  readonly disabled: boolean;
  readonly available: boolean;
  readonly modelFailure: string;
  readonly workspace?: ConversationWorkspace;
  readonly workspaceFailure: string;
  readonly onChange: (value: ModelSelection) => void;
  readonly onReset: () => void;
  readonly onSettings: () => void;
}

export function WorkbenchExecutionSettings(props: Props): React.JSX.Element {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [open, setOpen] = useState(false);
  const title = zh ? "执行设置" : "Execution settings";
  const directoryLabel = zh ? (props.workspace?.source === "task" ? "任务目录" : props.workspace?.source === "session" ? "当前会话目录" : "项目目录") : (props.workspace?.source === "task" ? "Task directory" : props.workspace?.source === "session" ? "Current session directory" : "Project directory");
  return <>
    <ChatToolbarButton title={title} aria-label={title} disabled={!props.available} onClick={() => setOpen(true)}><Settings2 size={16} /></ChatToolbarButton>
    <Dialog open={open} onOpenChange={setOpen} title={title} icon={<Settings2 size={19} />} className="native-execution-settings">
      <DialogSection title={zh ? "后续任务模型" : "Model for subsequent tasks"}>
        <div className="native-workbench-model" aria-label={zh ? "画布执行模型" : "Canvas execution model"}>
          <span>{zh ? (props.overridden ? "画布覆盖" : "应用默认") : (props.overridden ? "Canvas override" : "Application default")}</span>
          <ModelMenu profiles={props.profiles} selection={props.selection} disabled={props.disabled} onChange={props.onChange} onSettings={() => { setOpen(false); props.onSettings(); }} />
          {props.overridden && <ChatToolbarButton title={zh ? "恢复默认模型" : "Use default model"} aria-label={zh ? "恢复默认模型" : "Use default model"} disabled={props.disabled} onClick={props.onReset}><RotateCcw size={14} /></ChatToolbarButton>}
        </div>
        {props.modelFailure && <p role="alert" className="run-error">{props.modelFailure}</p>}
      </DialogSection>
      <DialogSection title={directoryLabel}>
        <div className="native-execution-directory"><FolderOpen size={16} /><span>{props.workspaceFailure || props.workspace?.path || (props.workspace ? (zh ? "尚未分配" : "Not allocated") : (zh ? "读取目录…" : "Loading directory…"))}</span></div>
      </DialogSection>
    </Dialog>
  </>;
}
