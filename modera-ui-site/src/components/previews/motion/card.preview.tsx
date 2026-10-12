import { Compass, Layers, Sparkles } from "@modera/ui/icons";
import { Button, Card, CardContent, CardDescription, CardFooter, CardGrid, CardHeader, CardMedia, CardTitle, useUi } from "@modera/ui";

export default function CardPreview() {
  const en = useUi().locale === "en";
  return <div className="demo-stack">
    <CardGrid columns={2}>
      <Card interactive><CardHeader><CardMedia><Compass size={21} /></CardMedia><div><CardTitle>{en ? "Explore" : "探索"}</CardTitle><CardDescription>{en ? "Find tools for your workflow." : "寻找适合工作流程的工具。"}</CardDescription></div></CardHeader><CardContent>v1.2 · 175 KB</CardContent><CardFooter><span>{en ? "Productivity" : "效率"}</span><Button variant="primary" size="small">{en ? "Install" : "安装"}</Button></CardFooter></Card>
      <Card interactive><CardHeader><CardMedia><Layers size={21} /></CardMedia><div><CardTitle>{en ? "Workspace" : "工作区"}</CardTitle><CardDescription>{en ? "Organize related files and actions." : "整理相关文件和操作。"}</CardDescription></div></CardHeader><CardContent>v0.9 · 360 KB</CardContent><CardFooter><span>{en ? "Files" : "文件"}</span><Button variant="primary" size="small">{en ? "Install" : "安装"}</Button></CardFooter></Card>
    </CardGrid>
    <Card variant="ghost"><CardHeader><CardMedia><Sparkles size={20} /></CardMedia><div><CardTitle>{en ? "Ghost card" : "无边框卡片"}</CardTitle><CardDescription>{en ? "A lighter surface for grouped content." : "适合分组内容的轻量表面。"}</CardDescription></div></CardHeader></Card>
  </div>;
}
