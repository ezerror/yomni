import { AppMark } from "./AppMark";
import "./window-titlebar.css";

/** Window controls use Electron's native overlay (snap layouts, accessibility, OS shortcuts). */
export function WindowTitlebar(): React.JSX.Element {
  return (
    <header className="window-titlebar">
      <AppMark />
      <span>Modera</span>
    </header>
  );
}
