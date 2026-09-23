import { Button, IconButton } from "@modera/ui";
import { Plus } from "lucide-react";
export default function Example() {
  return (
    <div className="demo-row">
      <Button variant="primary">创建连接</Button>
      <Button>检查连接</Button>
      <Button variant="ghost">取消</Button>
      <Button variant="danger">删除</Button>
      <IconButton aria-label="新增">
        <Plus size={16} />
      </IconButton>
      <Button loading>连接中</Button>
      <Button disabled>不可用</Button>
    </div>
  );
}
