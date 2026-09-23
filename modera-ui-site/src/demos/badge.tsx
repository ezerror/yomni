import { Badge } from "@modera/ui";
export default function Example() {
  return (
    <div className="demo-row">
      <Badge>等待中</Badge>
      <Badge tone="success">已完成</Badge>
      <Badge tone="warning">需确认</Badge>
      <Badge tone="danger">失败</Badge>
    </div>
  );
}
