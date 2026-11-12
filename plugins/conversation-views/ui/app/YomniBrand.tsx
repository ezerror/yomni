import { YomniLogo } from "@yomni/ui/yomni-logo";

export function YomniBrand() {
  return (
    <span className="app-sidebar-logo">
      <YomniLogo width={24} height={24} aria-hidden="true" />
      <span>Yomni</span>
    </span>
  );
}
