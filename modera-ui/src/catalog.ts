export interface ApiProperty { name: string; type: string; description: string; required?: boolean; defaultValue?: string; }
export interface ApiSection { name: string; props: ApiProperty[]; }
export interface ComponentDoc { id: string; name: string; category: "基础" | "组合" | "Agent"; summary: string; use: string; avoid: string; props: ApiProperty[]; apiSections?: ApiSection[]; states: string[]; }
const prop = (name: string, type: string, description: string, required = false): ApiProperty => ({ name, type, description, required });
export const catalog: readonly ComponentDoc[] = [
  { id: "button", name: "Button", category: "基础", summary: "设置页原有的轻量操作按钮。", use: "普通、主要和安静操作。", avoid: "不要为每个动作额外发明样式模式。", props: [prop("variant", "default | primary | secondary | quiet | ghost | outline", "默认 default"), prop("size", "default | small | large | icon", "控件高度"), prop("loading", "boolean", "忙碌状态"), prop("ripple", "boolean", "按压涟漪")], states: ["普通", "主要", "禁用", "加载"] },
  { id: "input", name: "Input", category: "基础", summary: "带可见标签的标准输入控件。", use: "地址、超时、带单位的数值和多行域名输入；min、max、step 使用原生属性。", avoid: "不要用占位符代替标签。", props: [prop("label", "string", "字段标签", true), prop("onChange", "(value: string) => void", "输入值变化"), prop("hint", "string", "辅助说明"), prop("unit", "string", "数值输入后的单位"), prop("error", "string | boolean", "错误状态与消息"), prop("success", "boolean", "成功状态"), prop("leftIcon / rightIcon", "ReactNode", "输入框图标或动作"), prop("reserveErrorLine", "boolean", "保留消息行高度"), prop("hideLabel", "boolean", "已有外部标签时仅视觉隐藏内部标签"), prop("min / max / step", "number", "原生数值范围与步长"), prop("…native", "InputHTMLAttributes / TextareaHTMLAttributes", "原生输入属性")], states: ["空值", "输入", "错误", "成功", "图标", "禁用", "多行", "数值单位"] },
  { id: "select", name: "Select", category: "基础", summary: "全局唯一的标准下拉框。", use: "选项由调用方传入，保留键盘交互。", avoid: "不要为设置页再创建另一套 Select。", props: [prop("label", "string", "可访问名称", true), prop("value", "string", "当前选项", true), prop("options", "SelectOption[]", "可选项", true), prop("onValueChange", "callback", "选择回调", true), prop("open / onOpenChange", "boolean / callback", "受控展开状态"), prop("width?", "full | compact", "触发器宽度")], states: ["关闭", "打开", "选中", "禁用"] },
  { id: "combobox", name: "Combobox", category: "基础", summary: "可搜索的单选列表，支持分组、键盘导航与空结果。", use: "选项较多或需要按名称搜索时使用。", avoid: "少量固定选项优先使用 Select。", props: [prop("label", "string", "可访问名称", true), prop("value", "string", "当前值", true), prop("options", "ChoiceOption[]", "支持 group、description、keywords 与 disabled", true), prop("onValueChange", "callback", "选择回调", true), prop("filter", "callback", "可选自定义过滤器"), prop("open / onOpenChange", "boolean / callback", "受控展开状态")], states: ["搜索", "分组", "空结果", "禁用"] },
  { id: "multi-select", name: "MultiSelect", category: "基础", summary: "可搜索的多选列表，选中项以标签展示。", use: "从较多选项中选择多个值。", avoid: "仅有一个值时使用 Select 或 Combobox。", props: [prop("label", "string", "可访问名称", true), prop("value", "string[]", "当前值", true), prop("options", "ChoiceOption[]", "可选项", true), prop("onValueChange", "callback", "选择回调", true), prop("filter", "callback", "可选自定义过滤器")], states: ["多选", "移除", "搜索", "空结果", "禁用"] },
  { id: "switch", name: "Switch", category: "基础", summary: "标准二元开关。", use: "用于立即生效的二元设置。", avoid: "不要将开关用作一次性动作。", props: [prop("label", "string", "开关名称", true), prop("checked", "boolean", "状态", true), prop("onCheckedChange", "callback", "变更回调", true), prop("showLabel", "boolean", "是否在开关旁显示标签"), prop("disabled", "boolean", "禁用")], states: ["开", "关", "禁用"] },
  { id: "dialog", name: "Dialog", category: "基础", summary: "支持基础与宽幅编辑布局的通用对话框。", use: "用图标标题、滚动内容、分区卡片、状态提示和底部操作组合编辑流程。", avoid: "不要把具体服务字段固化进 Dialog。", props: [], apiSections: [
    { name: "Dialog", props: [prop("open", "boolean", "受控展开状态", true), prop("onOpenChange", "(open: boolean) => void", "展开状态回调", true), prop("title", "string", "标题", true), prop("description?", "string", "副标题"), prop("icon?", "ReactNode", "标题图标"), prop("size?", '"default" | "wide"', "宽度与滚动布局，默认 default"), prop("children", "ReactNode", "滚动内容", true), prop("footerStart?", "ReactNode", "底部左侧状态"), prop("footer?", "ReactNode", "底部右侧操作")] },
    { name: "DialogSection", props: [prop("title", "string", "分区标题", true), prop("description?", "string", "分区说明"), prop("actions?", "ReactNode", "分区右侧操作"), prop("children", "ReactNode", "分区内容", true)] },
    { name: "DialogNotice", props: [prop("tone?", '"default" | "error" | "success"', "提示状态，默认 default"), prop("children", "ReactNode", "提示内容", true)] },
  ], states: ["基础", "宽幅编辑", "键盘", "深色"] },
  { id: "action-tile", name: "ActionTile", category: "组合", summary: "带图标、说明和指向符号的操作入口。", use: "用于设置页面中的管理或导航入口。", avoid: "不要用作普通表单按钮。", props: [prop("icon", "ReactNode", "入口图标", true), prop("title", "string", "入口标题", true), prop("description", "string", "补充说明"), prop("onClick", "callback", "点击回调"), prop("disabled", "boolean", "禁用状态")], states: ["默认", "悬停", "禁用"] },
  { id: "manage-item", name: "ManageItem", category: "组合", summary: "带图标、说明、状态和操作的管理列表条目。", use: "组合插件、MCP 服务和模型服务列表。", avoid: "不要在条目内部处理安装或保存逻辑。", props: [prop("icon", "ReactNode", "图标", true), prop("title", "string", "标题", true), prop("description?", "string", "说明"), prop("badge?", "ReactNode", "类型或状态标签"), prop("actions?", "ReactNode", "附加操作"), prop("variant?", '"card" | "row"', "卡片或克制的列表行"), prop("enabled?", "boolean", "启用状态"), prop("onEnabledChange?", "(enabled: boolean) => void", "状态变更"), prop("onOpen?", "() => void", "打开详情"), prop("disabled?", "boolean", "禁用")], states: ["插件", "MCP", "模型", "操作", "禁用", "悬停"] },
  { id: "card", name: "Card", category: "组合", summary: "可组合的卡片与响应式网格。", use: "使用 CardHeader、CardMedia、CardContent 和 CardFooter 组织市场条目。", avoid: "不要把插件安装或业务数据写进卡片组件。", props: [], apiSections: [
    { name: "CardGrid", props: [prop("columns?", "1 | 2 | 3", "网格栏数，默认 2"), prop("children", "ReactNode", "卡片列表", true)] },
    { name: "Card", props: [prop("variant?", '"outlined" | "ghost"', "边框形态，默认 outlined"), prop("interactive?", "boolean", "悬停反馈"), prop("children", "ReactNode", "卡片内容", true)] },
    { name: "CardHeader / CardTitle / CardDescription", props: [prop("children", "ReactNode", "标题和说明", true)] },
    { name: "CardMedia / CardContent / CardFooter", props: [prop("children", "ReactNode", "图标、正文和底部内容", true)] },
  ], states: ["描边", "无边框", "悬停", "两栏"] },
  { id: "toggle-row", name: "ToggleRow", category: "组合", summary: "带标题与说明的标准开关行。", use: "在设置面板中展示立即生效的开关及其说明。", avoid: "不要把业务保存逻辑放进行组件。", props: [prop("label", "string", "设置名称", true), prop("description", "ReactNode", "补充说明"), prop("checked", "boolean", "状态", true), prop("onCheckedChange", "callback", "变更回调", true), prop("disabled", "boolean", "禁用")], states: ["有说明", "无说明", "开启", "关闭", "禁用"] },
  { id: "tabs", name: "Tabs", category: "基础", summary: "支持 pill、segment、underline 三种外观与共享弹簧指示块的标签组件。", use: "用 TabsList、TabsTrigger 与 TabsContent 组合标签内容，也可只使用标签列表选择设置项。", avoid: "不要用于多选。", props: [], apiSections: [
    { name: "Tabs", props: [{ name: "defaultValue?", type: "string", description: "初始标签" }, { name: "value?", type: "string", description: "受控标签" }, { name: "onValueChange?", type: "(value: string) => void", description: "标签变更" }, { name: "variant?", type: '"pill" | "segment" | "underline" | "quiet"', description: "外观模式", defaultValue: "pill" }, { name: "className?", type: "string", description: "根节点类名" }] },
    { name: "TabsList", props: [{ name: "className?", type: "string", description: "列表类名" }, { name: "wrapperClassName?", type: "string", description: "滚动容器类名" }, { name: "aria-label?", type: "string", description: "标签组名称" }] },
    { name: "TabsTrigger", props: [{ name: "value", type: "string", description: "标签值", required: true }, { name: "count?", type: "number", description: "标签右侧计数" }, { name: "aria-label?", type: "string", description: "纯图标标签的可访问名称" }, { name: "className?", type: "string", description: "触发器类名" }, { name: "indicatorClassName?", type: "string", description: "选中指示块类名" }, { name: "disabled?", type: "boolean", description: "禁用标签" }] },
    { name: "TabsContent", props: [{ name: "value", type: "string", description: "对应标签值", required: true }, { name: "className?", type: "string", description: "内容类名" }] },
  ], states: ["Pill", "Segment", "Underline", "溢出", "键盘切换", "禁用"] },
  { id: "settings-panel", name: "SettingsPanel", category: "组合", summary: "自适应设置容器，支持卡片与偏好设置分组。", use: "card 用于搜索设置；preferences 用于横向偏好行。", avoid: "不要把业务字段固化进容器。", props: [prop("title", "string", "面板标题", true), prop("variant", "card | preferences", "默认 card"), prop("description", "string", "副标题"), prop("children", "ReactNode", "内部控件", true)], states: ["卡片", "偏好分组", "窄屏"] },
  { id: "form", name: "Form", category: "组合", summary: "由键值表单项构成的设置表单，支持一栏或两栏。", use: "在 SettingsPanel 内用 FormItem 组合输入、选择、开关等标准控件。", avoid: "不要在表单布局组件里处理业务保存。", props: [], apiSections: [
    { name: "Form", props: [prop("columns?", "1 | 2", "表单栏数，默认 1"), prop("children", "ReactNode", "表单项", true), prop("onSubmit?", "FormEventHandler", "可选提交处理；默认阻止浏览器导航"), prop("className?", "string", "根节点类名")] },
    { name: "FormItem", props: [prop("label", "string", "设置项名称", true), prop("description?", "string", "补充说明"), prop("variant?", '"stacked" | "inline"', "上下或横向键值布局，默认 stacked"), prop("span?", '1 | "full"', "两栏表单中占一栏或整行"), prop("children", "ReactNode", "标准 UI 控件", true), prop("className?", "string", "表单项类名")] },
  ], states: ["一栏", "两栏", "上下", "横向", "窄屏"] },
  { id: "settings-columns", name: "SettingsColumns", category: "组合", summary: "SettingsPage 内设置面板的一栏或两栏布局。", use: "组织 SettingsPanel，不决定面板内部表单项的栏数。", avoid: "不要在每个页面中重复实现面板网格。", props: [prop("columns", "1 | 2", "面板栏数，默认 2"), prop("children", "ReactNode", "设置面板", true), prop("className", "string", "容器类名")], states: ["一栏", "两栏", "窄屏"] },
  { id: "settings-page", name: "Settings", category: "组合", summary: "设置页标题、信息条与响应式面板布局。", use: "用来组织已有产品设置内容。", avoid: "不要在 UI 库中读取配置或扫描浏览器。", props: [], states: ["桌面", "窄屏", "深色"] },
  { id: "token-activity", name: "TokenActivity", category: "Agent", summary: "用量统计中的 53 周 Token 活动。", use: "传入按日聚合的真实 Token 数据。", avoid: "不要在组件内请求业务数据。", props: [prop("days", "TokenActivityDay[]", "每日统计", true), prop("mode", "daily | weekly | cumulative", "可受控的视图")], states: ["每日", "每周", "累计"] },
];
export const compoundApiSections: Record<string, ApiSection[]> = {
  "settings-page": [
    { name: "SettingsPage", props: [prop("title", "string", "页面标题", true), prop("description?", "string", "页面说明"), prop("actions?", "ReactNode", "标题旁的操作"), prop("children", "ReactNode", "页面内容", true), prop("className?", "string", "根节点类名")] },
    { name: "SettingsSummary", props: [prop("items", "SettingsMetric[]", "概览指标；每项包含 icon、value、label，可选 title", true)] },
    { name: "SettingsColumns", props: [prop("columns?", "1 | 2", "面板栏数，默认 2"), prop("children", "ReactNode", "设置面板", true), prop("className?", "string", "容器类名")] },
  ],
  select: [
    { name: "Select", props: [prop("value?", "string", "受控值"), prop("defaultValue?", "string", "初始值"), prop("onValueChange?", "(value: string) => void", "选择回调"), prop("open?", "boolean", "受控展开状态"), prop("onOpenChange?", "(open: boolean) => void", "展开回调"), prop("disabled?", "boolean", "禁用"), prop("width?", "full | compact", "宽度，默认 full") ] },
    { name: "SelectTrigger", props: [prop("className?", "string", "触发器类名"), prop("aria-label?", "string", "可访问名称")] },
    { name: "SelectValue", props: [prop("placeholder?", "string", "未选中时的文字")] },
    { name: "SelectContent", props: [prop("className?", "string", "弹出列表类名")] },
    { name: "SelectItem", props: [prop("value", "string", "选项值", true), prop("disabled?", "boolean", "禁用选项"), prop("className?", "string", "选项类名")] },
  ],
  combobox: [
    { name: "Combobox", props: [prop("value?", "string", "受控值"), prop("defaultValue?", "string", "初始值"), prop("onValueChange?", "(value: string) => void", "选择回调"), prop("filter?", "(option, query) => boolean", "自定义过滤"), prop("disabled?", "boolean", "禁用")] },
    { name: "ComboboxTrigger / ComboboxInput / ComboboxValue", props: [prop("placeholder?", "string", "输入提示文字"), prop("aria-label?", "string", "输入框名称")] },
    { name: "ComboboxContent / ComboboxList", props: [prop("ariaLabel?", "string", "列表名称")] },
    { name: "ComboboxGroup / ComboboxLabel / ComboboxSeparator / ComboboxEmpty", props: [prop("children?", "ReactNode", "分组标题或空结果内容")] },
    { name: "ComboboxItem", props: [prop("value", "string", "选项值", true), prop("textValue?", "string", "搜索与展示文字"), prop("keywords?", "string[]", "额外搜索词"), prop("disabled?", "boolean", "禁用选项")] },
  ],
  "multi-select": [
    { name: "MultiSelect", props: [prop("value?", "string[]", "受控值"), prop("defaultValue?", "string[]", "初始值"), prop("onValueChange?", "(value: string[]) => void", "选择回调"), prop("filter?", "(option, query) => boolean", "自定义过滤"), prop("disabled?", "boolean", "禁用")] },
    { name: "MultiSelectTrigger / MultiSelectInput / MultiSelectValue", props: [prop("placeholder?", "string", "输入提示文字"), prop("aria-label?", "string", "输入框名称")] },
    { name: "MultiSelectContent / MultiSelectList", props: [prop("ariaLabel?", "string", "列表名称")] },
    { name: "MultiSelectGroup / MultiSelectLabel / MultiSelectSeparator / MultiSelectEmpty", props: [prop("children?", "ReactNode", "分组标题或空结果内容")] },
    { name: "MultiSelectItem", props: [prop("value", "string", "选项值", true), prop("textValue?", "string", "搜索与展示文字"), prop("keywords?", "string[]", "额外搜索词"), prop("disabled?", "boolean", "禁用选项")] },
  ],
};
