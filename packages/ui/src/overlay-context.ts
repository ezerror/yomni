import { createContext } from "react";

/** A modal's full viewport region, outside its card's transform and scroll clip. */
export const OverlayHostContext = createContext<HTMLElement | null>(null);
