import { YomniLogo } from "@yomni/ui/yomni-logo";

export function YomniBrand() {
  return (
    <svg
      className="app-sidebar-logo"
      viewBox="0 0 132 36.5"
      width="132"
      height="36.5"
      role="img"
      aria-label="Yomni"
    >
      <YomniLogo x="0.8" y="0.8" width="34.9" height="34.9" />
      <text
        x="45"
        y="28"
        fill="currentColor"
        fontFamily="inherit"
        fontSize="29"
        fontWeight="700"
        letterSpacing="1.5"
      >
        Yomni
      </text>
    </svg>
  );
}
