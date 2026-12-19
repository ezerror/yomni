import { createContext, useContext, useLayoutEffect, useRef } from "react";

export const TranscriptReveal = createContext<(() => void) | undefined>(undefined);

/** When an existing placeholder expands above the viewport, let the transcript
 * owner keep its live edge aligned before paint. Never force a layout on mount
 * or take over the position of someone reading history. */
export function useTranscriptReveal(visible: boolean) {
  const reveal = useContext(TranscriptReveal);
  const previous = useRef(visible);
  useLayoutEffect(() => {
    const wasVisible = previous.current;
    previous.current = visible;
    if (!wasVisible && visible) reveal?.();
  }, [visible, reveal]);
}
