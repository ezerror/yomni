import { i18n } from "./i18n";

const en = {
  groupChats: "Group chats",
  groupNew: "New group chat",
  groupCreate: "Create group",
  groupName: "Group name",
  groupMembers: "Members",
  groupBack: "Back",
  groupEdit: "Edit group",
  groupDelete: "Delete group",
  groupDeleteConfirm:
    "Delete this group and its chat history? The companions and their private chats will be kept.",
  groupWorkspace: "Open group workspace",
  groupSelectMembers: "Select at least two companions.",
  groupNeedsCompanions: "Create at least two companions to start a group.",
  groupCompose: "Message group",
  groupMention: "Mention a member",
  groupUnknownMention:
    "Choose a recipient from this group's members, or remove the mention.",
  groupAmbiguousMention:
    "More than one member has this name. Use the mention picker to choose one.",
  groupEveryone: "Everyone",
  groupSend: "Send",
  groupStop: "Stop",
  groupNoModel: "Select a model to send a group message.",
  groupYou: "You",
  groupWorking: "Working",
  groupWaiting: "Waiting for your input",
  groupConnectionLost:
    "Run status unavailable. Try stopping the run if this continues.",
  groupPending: "Up next: {{names}}",
  groupFailed: "This member's run failed.",
  groupInterrupted: "This member's run was interrupted.",
  groupCancelled: "This member's run was stopped.",
  groupSaveFailed:
    "Couldn't save the group. Check its name and members, then try again.",
  groupDeleteFailed: "Couldn't delete the group. Try again.",
  groupSendFailed: "Couldn't send the message. Try again.",
  groupRespondFailed: "Couldn't submit your response. Try again.",
  groupStopFailed: "Couldn't stop the group run. Try again.",
  groupApprove: "Approve once",
  groupReject: "Reject",
  groupApprovalUnavailable:
    "The approval details aren't available yet. You can reject this request or stop the run.",
};

const zh: Record<keyof typeof en, string> = {
  groupChats: "群聊",
  groupNew: "新建群聊",
  groupCreate: "创建群聊",
  groupName: "群名称",
  groupMembers: "成员",
  groupBack: "返回",
  groupEdit: "编辑群聊",
  groupDelete: "删除群聊",
  groupDeleteConfirm: "删除这个群聊及其聊天记录？伙伴及其私聊仍会保留。",
  groupWorkspace: "打开群工作区",
  groupSelectMembers: "请至少选择两位伙伴。",
  groupNeedsCompanions: "创建至少两位伙伴后即可发起群聊。",
  groupCompose: "发送群消息",
  groupMention: "提及成员",
  groupUnknownMention: "请从当前群聊中选择接收人，或移除这处提及。",
  groupAmbiguousMention: "有多位成员使用这个名字。请通过提及菜单选择一位。",
  groupEveryone: "所有人",
  groupSend: "发送",
  groupStop: "停止",
  groupNoModel: "选择模型后即可发送群消息。",
  groupYou: "你",
  groupWorking: "执行中",
  groupWaiting: "等待你的操作",
  groupConnectionLost: "暂时无法获取执行状态。如果持续如此，可以尝试停止执行。",
  groupPending: "接下来：{{names}}",
  groupFailed: "此成员执行失败。",
  groupInterrupted: "此成员的执行已中断。",
  groupCancelled: "此成员的执行已停止。",
  groupSaveFailed: "无法保存群聊。请检查名称和成员后重试。",
  groupDeleteFailed: "无法删除群聊，请重试。",
  groupSendFailed: "无法发送消息，请重试。",
  groupRespondFailed: "无法提交回应，请重试。",
  groupStopFailed: "无法停止执行，请重试。",
  groupApprove: "仅批准本次",
  groupReject: "拒绝",
  groupApprovalUnavailable: "暂时无法查看审批详情。你可以拒绝申请或停止执行。",
};

for (const [locale, messages] of Object.entries({ en, zh, "zh-CN": zh })) {
  i18n.addResourceBundle(locale, "assistants", messages, true, true);
}
