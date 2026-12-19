import * as React from "react";
import { createPortal } from "react-dom";
import type {
  PluginWorkspaceModeProps,
  WorkspaceModeLayout,
} from "@yomni/contracts";

type Content = WorkspaceModeLayout<React.ReactNode>;
type LayoutProps = Pick<
  PluginWorkspaceModeProps<React.ReactNode>,
  "defaultLayout" | "renderLayout"
>;
const Targets = React.createContext<{
  sidebar: HTMLDivElement | null;
  main: HTMLDivElement | null;
  setCustom(value: boolean): void;
} | null>(null);

function Projection({ content }: { content?: Content }) {
  const targets = React.useContext(Targets)!;
  const custom = content !== undefined;
  React.useLayoutEffect(
    () => targets.setCustom(custom),
    [targets.setCustom, custom],
  );
  if (!content) return null;
  return (
    <>
      {targets.sidebar && createPortal(content.sidebar, targets.sidebar)}
      {targets.main && createPortal(content.main, targets.main)}
    </>
  );
}

/** The shell is a sibling of mode controllers, so their replacement cannot unmount it. */
export function WorkspaceModeLayoutFrame({
  activeHandle,
  renderLayout,
  children,
}: {
  activeHandle: string | undefined;
  renderLayout(
    content: Content | undefined,
    layout: LayoutProps,
  ): React.ReactNode;
  children(props: LayoutProps): React.ReactNode;
}) {
  // A projection belongs to one controller. Carrying the old boolean into
  // the next mode displaces the shared project list for a commit, tearing
  // down every sidebar contribution before the next layout effect runs.
  const [projectedHandle, setProjectedHandle] = React.useState<string>();
  const custom = activeHandle !== undefined && projectedHandle === activeHandle;
  const setCustom = React.useCallback((projected: boolean) => {
    setProjectedHandle(projected ? activeHandle : undefined);
  }, [activeHandle]);
  const [sidebar, setSidebar] = React.useState<HTMLDivElement | null>(null);
  const [main, setMain] = React.useState<HTMLDivElement | null>(null);
  const targets = React.useMemo(
    () => ({ sidebar, main, setCustom }),
    [sidebar, main, setCustom],
  );
  const layoutProps = React.useMemo(
    () => ({
      defaultLayout: <Projection />,
      renderLayout: (content: Content) => <Projection content={content} />,
    }),
    [],
  );
  return (
    <Targets.Provider value={targets}>
      {renderLayout(
        custom
          ? {
              sidebar: (
                <div
                  className="workspace-mode-sidebar-region"
                  ref={setSidebar}
                />
              ),
              main: (
                <div className="workspace-mode-main-region" ref={setMain} />
              ),
            }
          : undefined,
        layoutProps,
      )}
      {children(layoutProps)}
    </Targets.Provider>
  );
}
