// The standard plugin build forwards this CJS implementation through src/index.ts.
// The UI lives separately in ui/, not in the host application.
const {
  toolProviderContributions,
} = require("@yomni/plugin-sdk/tool-provider");
const definition = require("./yomni-manifest.json").tools[0];

exports.activate = async (host) => {
  const greeting = async (context) =>
    (
      await host.config?.read({
        ...(context.projectId ? { projectId: context.projectId } : {}),
        ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      })
    )?.values.greeting ?? "Hello!";
  // Memory only: sessions are separate; unloading/restarting clears the messages.
  const messages = new Map();
  const panelId = "example.hello.panel";
  function save(message, context) {
    context.signal.throwIfAborted();
    if (typeof message !== "string" || !message.trim())
      throw new Error("Enter a greeting");
    messages.set(context.sessionId, message.trim());
    return { message: message.trim() };
  }

  return toolProviderContributions(host, {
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
        slot: "yomni.tool.approval",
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
        slot: "yomni.conversation.before-composer",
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
            ],
          };
        },
      },
      {
        id: "example.hello.sidebar",
        slot: "yomni.ui.panel",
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
        slot: "yomni.tool.result",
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
  });
};
