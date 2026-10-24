import type { PublicTasksApi } from "./public-tasks";
export type InteractionLevel = "info" | "success" | "warning" | "error";
export interface MessageAction {
  id: string;
  title: string;
  command: string;
  input: unknown;
}
export interface MessageInput {
  key?: string;
  text: string;
  level?: InteractionLevel | "loading";
  actions?: MessageAction[];
}
export interface DialogInput {
  title: string;
  description?: string;
  content?: string;
  confirmText?: string;
  tone?: "danger";
  label?: string;
  initialValue?: string;
}
export interface InteractionHandle {
  readonly id: string;
  close(): Promise<void>;
}
export interface MessageHandle extends InteractionHandle {
  update(patch: Partial<MessageInput>): Promise<void>;
}
export interface PublicInteractionsApi {
  toast: {
    show(input: {
      key?: string;
      text: string;
      level?: InteractionLevel;
      durationMs?: number;
    }): Promise<InteractionHandle>;
  };
  message: { show(input: MessageInput): Promise<MessageHandle> };
  dialog: {
    confirm(input: DialogInput): Promise<boolean>;
    prompt(input: DialogInput): Promise<string | null>;
    alert(input: DialogInput): Promise<void>;
  };
  picker: {
    directory(input?: { title?: string }): Promise<string | null>;
    files(input?: {
      title?: string;
      multiple?: boolean;
    }): Promise<string[] | null>;
  };
}
export interface PublicCapabilitiesApi extends PublicInteractionsApi {
  tasks: PublicTasksApi;
  notification: {
    publish(
      input: import("./notifications").NotificationInput,
    ): Promise<import("./notifications").NotificationRecord>;
    update(
      id: string,
      patch: Partial<
        Pick<
          import("./notifications").NotificationInput,
          "title" | "body" | "pending"
        >
      >,
    ): Promise<void>;
  };
}
export interface ApprovalChoice {
  id: string;
  title: string;
}
export interface InteractionRecord {
  choices?: readonly ApprovalChoice[];
  id: string;
  source: string;
  owner: string;
  projectId?: string;
  viewId?: string;
  kind: "toast" | "message" | "alert" | "confirm" | "prompt" | "approval";
  text: string;
  title?: string;
  description?: string;
  level?: InteractionLevel | "loading";
  actions?: MessageAction[];
  confirmText?: string;
  tone?: "danger";
  label?: string;
  initialValue?: string;
}
export interface PublicHostViewApi {
  list(): Promise<InteractionRecord[]>;
  respond(id: string, value: boolean | string | null): Promise<void>;
  action(id: string, action: string): Promise<void>;
  onChanged(listener: () => void): () => void;
  tasks(): Promise<import("./public-tasks").TaskSnapshot[]>;
  taskResult(id: string): Promise<unknown>;
  cancelTask(id: string): Promise<void>;
  dismissTask(id: string): Promise<void>;
}
