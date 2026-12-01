import { createContext } from "react";

/** A modal's full viewport region, outside its card's transform and scroll clip. */
export const OverlayHostContext = createContext<HTMLElement | null>(null);

/** Register a modal opened by a descendant of a native popover. */
export const PopoverModalContext = createContext<(() => () => void) | null>(null);
