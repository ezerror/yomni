import { DiffView } from "@modera/ui/agent";
export default function Example() {
  return (
    <DiffView
      label="settings.ts"
      lines={[
        { kind: "context", line: 1, text: "export const preferences = {" },
        { kind: "remove", line: 2, text: '  theme: "light",' },
        { kind: "add", line: 2, text: '  theme: "system",' },
        { kind: "context", line: 3, text: "};" },
      ]}
    />
  );
}
