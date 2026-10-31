import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Cpu,
  FolderOpen,
  RotateCcw,
  Settings2,
  UserRound,
} from "@anypal/ui/icons";
import { ChatToolbarButton } from "@anypal/ui/chat";
import { Dialog, DialogSection } from "@anypal/ui/dialog";
import type {
  ConversationWorkspace,
  ModelProfile,
  ModelSelection,
  PluginUiRequest,
} from "@anypal/contracts";
import { ModelMenu } from "./ModelMenu";
import { WorkbenchRolePicker } from "./WorkbenchRolePicker";

interface Props {
  readonly profiles: readonly ModelProfile[];
  readonly selection: ModelSelection;
  readonly overridden: boolean;
  readonly draft?: boolean;
  readonly disabled: boolean;
  readonly available: boolean;
  readonly modelFailure: string;
  readonly workspace?: ConversationWorkspace;
  readonly workspaceFailure: string;
  readonly currentRole?: {
    readonly name: string;
    readonly selection: ModelSelection;
  };
  readonly onChange: (value: ModelSelection) => void;
  readonly onReset: () => void;
  readonly onSettings: () => void;
  readonly roleRequest?: PluginUiRequest;
  readonly roleId?: string;
  readonly roleFailure?: string;
  readonly onRoleChange?: (roleId?: string) => void;
}

export function WorkbenchExecutionSettings(props: Props): React.JSX.Element {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [open, setOpen] = useState(false);
  const title = props.draft
    ? zh
      ? "草稿执行设置"
      : "Draft execution settings"
    : zh
      ? "执行设置"
      : "Execution settings";
  const directoryLabel =
    props.draft && props.workspace?.source === "session"
      ? zh
        ? "新会话目录"
        : "New conversation directory"
      : zh
        ? props.workspace?.source === "task"
          ? "任务目录"
          : props.workspace?.source === "session"
            ? "当前会话目录"
            : "项目目录"
        : props.workspace?.source === "task"
          ? "Task directory"
          : props.workspace?.source === "session"
            ? "Current session directory"
            : "Project directory";
  return (
    <>
      <ChatToolbarButton
        title={title}
        aria-label={title}
        disabled={!props.available}
        onClick={() => setOpen(true)}
      >
        <Settings2 size={16} />
      </ChatToolbarButton>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        icon={<Settings2 size={19} />}
        className="native-execution-settings"
      >
        {open && props.roleRequest && props.onRoleChange && (
          <DialogSection title={zh ? "智能体角色" : "Agent role"}>
            <WorkbenchRolePicker
              request={props.roleRequest}
              roleId={props.roleId}
              disabled={props.disabled}
              zh={zh}
              draft={!!props.draft}
              onChange={props.onRoleChange}
            />
            {props.roleFailure && (
              <p role="alert" className="run-error">
                {props.roleFailure}
              </p>
            )}
          </DialogSection>
        )}
        {props.currentRole && (
          <DialogSection
            title={zh ? "当前角色会话" : "Current role conversation"}
          >
            <div className="native-execution-role">
              <UserRound size={16} />
              <span>{props.currentRole.name}</span>
            </div>
            <div
              className="native-execution-role-model"
              aria-label={zh ? "角色固定模型" : "Locked role model"}
            >
              <Cpu size={16} />
              <span title={props.currentRole.selection.model}>
                {props.currentRole.selection.model}
              </span>
            </div>
          </DialogSection>
        )}
        <DialogSection
          title={
            props.draft
              ? zh
                ? "当前草稿模型"
                : "Current draft model"
              : zh
                ? props.currentRole
                  ? "新独立任务模型"
                  : "后续任务模型"
                : props.currentRole
                  ? "Model for new independent tasks"
                  : "Model for subsequent tasks"
          }
        >
          <div
            className="native-workbench-model"
            aria-label={
              props.draft
                ? zh
                  ? "草稿执行模型"
                  : "Draft execution model"
                : zh
                  ? "画布执行模型"
                  : "Canvas execution model"
            }
          >
            <span>
              {props.draft
                ? zh
                  ? "当前草稿"
                  : "Current draft"
                : zh
                  ? props.overridden
                    ? "画布覆盖"
                    : "应用默认"
                  : props.overridden
                    ? "Canvas override"
                    : "Application default"}
            </span>
            <ModelMenu
              profiles={props.profiles}
              selection={props.selection}
              disabled={props.disabled}
              onChange={props.onChange}
              onSettings={() => {
                setOpen(false);
                props.onSettings();
              }}
            />
            {props.overridden && (
              <ChatToolbarButton
                title={
                  props.draft
                    ? zh
                      ? "采用画布默认模型"
                      : "Use canvas default model"
                    : zh
                      ? "恢复默认模型"
                      : "Use default model"
                }
                aria-label={
                  props.draft
                    ? zh
                      ? "采用画布默认模型"
                      : "Use canvas default model"
                    : zh
                      ? "恢复默认模型"
                      : "Use default model"
                }
                disabled={props.disabled}
                onClick={props.onReset}
              >
                <RotateCcw size={14} />
              </ChatToolbarButton>
            )}
          </div>
          {props.modelFailure && (
            <p role="alert" className="run-error">
              {props.modelFailure}
            </p>
          )}
        </DialogSection>
        <DialogSection title={directoryLabel}>
          <div className="native-execution-directory">
            <FolderOpen size={16} />
            <span>
              {props.workspaceFailure ||
                props.workspace?.path ||
                (props.workspace
                  ? zh
                    ? "尚未分配"
                    : "Not allocated"
                  : zh
                    ? "读取目录…"
                    : "Loading directory…")}
            </span>
          </div>
        </DialogSection>
      </Dialog>
    </>
  );
}
