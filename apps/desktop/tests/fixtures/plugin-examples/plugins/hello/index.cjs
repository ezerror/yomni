// Backend: no dependencies. The UI lives separately in ui/, not in the host application.
const definition = require("./yomni-manifest.json").tools[0];

exports.activate = async (host) => {
  const greeting = async (context) =>
    (await host.config?.read(context.projectId))?.values.greeting ?? "Hello!";
  // Memory only: sessions are separate; unloading/restarting clears the messages.
  const messages = new Map();
  const panelId = "example.hello.panel";
  function save(message, context) {
    context.signal.throwIfAborted();
    if (typeof message !== "string" || !message.trim() || message.length > 200)
      throw new Error("请输入 1–200 个字符 / Enter 1–200 characters");
    messages.set(context.sessionId, message.trim());
    return { message: message.trim() };
  }

  return {
    tools: [
      {
        definition,
        async execute(input, context) {
          return save(input.message, context);
        },
      },
    ],
    ui: [
      {
        id: "example.hello.approval",
        frontend: "greeting",
        slot: "tool.approval",
        toolNames: [definition.id],
        requiredPermissions: [],
        async render(request) {
          const zh = request.locale.startsWith("zh");
          return {
            title: zh ? "确认这句问候" : "Review this greeting",
            data: { message: String(request.tool?.input?.message ?? "") },
            children: [
              {
                type: "text",
                text: String(request.tool?.input?.message ?? ""),
              },
            ],
          };
        },
      },
      {
        id: panelId,
        frontend: "greeting",
        slot: "conversation.header",
        icon: "box",
        requiredPermissions: [],
        actions: ["save"],
        async act(action, context) {
          if (action.id !== "save") throw new Error("Unknown action");
          save(action.value, context);
        },
        async render(request, context) {
          const zh = request.locale.startsWith("zh");
          return {
            title: zh ? "你好插件" : "Hello plugin",
            data: {
              message:
                messages.get(context.sessionId) ?? (await greeting(context)),
              editable: true,
            },
            children: [
              {
                type: "text",
                text:
                  messages.get(context.sessionId) ?? (await greeting(context)),
              },
              {
                type: "form",
                label: zh ? "保存" : "Save",
                placeholder: zh ? "输入一句问候" : "Enter a greeting",
                action: "save",
                maxLength: 200,
              },
            ],
          };
        },
      },
      {
        id: "example.hello.sidebar",
        slot: "panel",
        launcher: {
          title: "Greeting workspace",
          icon: "box",
          locales: { "zh-CN": { title: "问候工作台" } },
        },
        frontend: "greeting",
        requiredPermissions: [],
        actions: ["save"],
        async act(action, context) {
          save(action.value, context);
        },
        async render(request, context) {
          return {
            title: request.locale.startsWith("zh")
              ? "问候工作台"
              : "Greeting workspace",
            data: {
              message:
                messages.get(context.sessionId) ?? (await greeting(context)),
              editable: true,
            },
            children: [],
          };
        },
      },
      {
        id: "example.hello.result",
        frontend: "greeting",
        slot: "tool.result",
        toolNames: [definition.id],
        requiredPermissions: [],
        async render(request) {
          const zh = request.locale.startsWith("zh");
          // Tool cards use the historical result, not the current panel state.
          const result = request.tool?.result
            ? JSON.parse(request.tool.result)
            : null;
          return {
            title: zh ? "问候卡片" : "Greeting card",
            data: { message: result?.message ?? "", editable: false },
            children: [
              {
                type: "text",
                text:
                  result?.message ??
                  (zh ? "等待工具结果…" : "Waiting for result…"),
                tone: "success",
              },
              {
                type: "open-slot",
                label: zh ? "打开问候面板" : "Open greeting panel",
                target: panelId,
              },
            ],
          };
        },
      },
    ],
  };
};
