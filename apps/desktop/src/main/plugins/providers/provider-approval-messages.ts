/** Stable host approval messages; language selection uses the shared locale resolver. */
export const approvalMessages = {
  en: {
    request: (source: string, title: string) => `${source} requests: ${title}`,
    using: "Using",
    scope: "Always allow applies only to this project, source and provider.",
    deny: "Deny",
    once: "Allow once",
    always: "Always allow",
    denied: (title: string) => `Denied: ${title}`,
  },
  zh: {
    request: (source: string, title: string) => `${source}请求${title}`,
    using: "使用",
    scope: "始终允许仅适用于当前项目、此来源和此提供者。",
    deny: "拒绝",
    once: "允许一次",
    always: "始终允许",
    denied: (title: string) => `已拒绝：${title}`,
  },
};
