# 插件开发速查表

这是随应用提供的中文速查入口。完整章节见 [开发手册目录](index.md)，分步操作见 [第一个插件](first-plugin.md)，当前版本公开导入路径和全部公共 UI 位置见 [自动生成 API 表](api-map.md)。模型可以按需查询同一份资料，不要求源码检出或联网。

| 要做什么                       | 形态和声明                                                                                    | 接口与要点                                                              | 继续阅读                          |
| ------------------------------ | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------- |
| 一个 HTML/CSS/TS 面板          | `runtime: frontend`；模板中的前端、面板声明                                                   | `{yomni}` 使用浏览器入口；`ready()` 后可用                              | first-plugin、panel-ui            |
| 读项目列表                     | 根 `consumes.projects` 绑定 `yomni.projects.catalog@1`，clone；申请 `yomni.app-projects.read` | `snapshot({})` 返回 revision 与 snapshot，不直接返回数组                | data-and-services                 |
| 修改项目名称                   | 绑定 `yomni.projects.operations@1`，申请 `.write`                                             | `rename({id,name})`；服务调用 scope 的 projectId 对应用户选择的真实项目 | data-and-services                 |
| 项目变化自动更新               | catalog 的 `changed` 事件及 read 权限                                                         | 先订阅再快照；按 revision 合并；关闭频道；断线后重新订阅                | events-and-lifecycle              |
| 读取会话、文件、模型、任务     | 查询 services/access 和精确类型                                                               | 各领域作用域和事件含义不同，不能照搬项目载荷                            | recipes                           |
| 获取和跟随面板上下文           | consumed command 声明对象 `yomni.frontend.context`                                            | `context.get/subscribe`；切换上下文时释放旧资源                         | permissions、events-and-lifecycle |
| 加入设置、侧栏、输入框或工具卡 | Node；声明对应 UI 位置并注册贡献                                                              | 查询 slots/kinds，按当前位置的数据、版本和渲染方式接入                  | ui-slots                          |
| 提供模型工具、后端服务和事件   | Node；工具 schema 或 provides/contributions 声明                                              | 工具适配器、实际操作权限、参数校验与生命周期                            | tools-and-commands                |
| 保存设置、插件数据或凭据       | 配置 schema／公开存储接口与权限                                                               | 配置带修订；数据写自己管理区；凭据只经后端密文接口                      | configuration-and-storage         |
| 跟随主题、图标和语言           | 使用模板公共 CSS 或公共 React 控件                                                            | 英文源文案和中文翻译；中性色选中态；深浅色与窄窗验收                    | panel-ui、verification            |
| 直接安装、修复和更新           | 完整 sources；保持同一个插件 ID；更新传 parent                                                | install 构建并启用，read/revisions 找回源码；检查实际交互               | debugging-and-release             |

轻量插件可以读、写和订阅 clone 服务；需要提供工具、服务或后台工作才选 Node。轻量不意味着自动拥有权限，也不意味着可以访问宿主私有存储。

Node 模型工具须一并复制完整示例中的 `contributions:["services"]`、根级 `<插件ID>.tools` provider 声明和动态 `consumes.toolAuthorizations`，仅声明 `tools` 不够。修改插件 ID 时同步修改 provider 键；具体见 [工具与命令](tools-and-commands.md)。

## 最常见的声明错误

```json
{
  "declarations": {
    "consumes": {
      "commands": [
        {
          "id": "yomni.frontend.context",
          "reason": "Observe the current panel context"
        }
      ]
    }
  }
}
```

commands 的条目是对象，不是字符串。服务 alias 放在清单根部 consumes；权限放 permissions；二者不能互相代替。界面写在 declarations.consumes.slots；Node 渲染器按贡献 ID 绑定，纯前端面板由加载器绑定。

## 拿到完整示例

```json
{"action":"reference","section":"examples","id":"examples/project-panel-frontend.json"}
{"action":"reference","section":"examples","id":"examples/project-panel-node.json"}
```

通过 `plugin_develop` 调用。返回内容是完整源码映射：JSON 的键为文件相对路径、值为文件文本。遇到 nextOffset 先取完后续页，拼接再解析。它们分别是可安装的轻量项目面板和带项目摘要工具的 Node 项目面板，不是缺少清单的代码片段。具体文件也能通过嵌套资源 ID 单独查询。

接口事实按当前安装版本查询：先看速查路径，再读目标服务/事件/命令/插槽的实时详情和精确公开类型。未激活提供者显示的未知方法不等于可调用 API。安装、启用、打开和实际功能验收分别记录；编译成功不代表交互成功。
