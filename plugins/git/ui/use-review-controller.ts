import { useSyncExternalStore } from "react";
import { reviewController } from "./review-controller";

export function useReviewController(scope: string, presentationState?: Map<string, unknown>) {
  const controller = reviewController(scope, presentationState);
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  return { controller, ...state };
}
