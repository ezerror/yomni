import { SourceList } from "@modera/ui/agent";
export default function Example() {
  return (
    <SourceList
      items={[
        {
          id: "radix",
          title: "Accessible interaction foundations",
          url: "https://www.radix-ui.com/primitives/docs/overview/accessibility",
          description: "焦点管理、键盘导航和组件语义。",
        },
        {
          id: "beui",
          title: "Motion that explains",
          url: "https://beui.dev/docs/motion-patterns",
          description: "按用途设计动效，保持状态之间的连续性。",
        },
      ]}
    />
  );
}
