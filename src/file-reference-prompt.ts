import type { PromptSectionContribution } from "@pal/contracts";

export const fileReferencePrompt: PromptSectionContribution = {
  async provide() {
    return [{
      id: "file-references",
      source: "文件管理器",
      text: "在正文中引用真实文件时，优先使用可点击的 Markdown 命名链接：[简短文件名或准确描述](绝对路径)。引用具体代码或规则且已核实位置时，可在目标路径内附上一基行号，例如 [仓库规则](D:/project/AGENTS.md:150)；不要编造路径或行号，不提供行号范围。含空格的路径使用尖括号包裹，例如 [项目说明](<D:/My Project/README.md:3>)。不要用反引号包裹整个链接，也不要在链接标签或目标内放反引号；文件链接不使用 file://、vscode:// 或 https:// URI。正文保留简短准确的名称，不手动添加文件图标或行号标签，界面会自动展示；不要为一两个文件制作路径表格或重复罗列同一个文件。分支名、命令、变量和确需逐字说明的路径仍用行内代码，不把它们当成文件链接；只有需要展示图片时使用 ![描述](图片绝对路径)。用户明确要求原始路径、纯文本、代码或特定格式时遵循用户要求。",
    }];
  },
};
