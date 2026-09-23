import { LogView } from "@modera/ui/agent";
export default function Example() {
  return (
    <LogView
      text={Array.from(
        { length: 14 },
        (_, i) =>
          `[${String(i + 1).padStart(2, "0")}] ${i === 13 ? "Build completed" : "Checking module…"}`,
      ).join("\n")}
      maxLines={6}
      label="构建输出"
    />
  );
}
