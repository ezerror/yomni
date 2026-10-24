import { useSyncExternalStore } from "react";
import { reviewController } from "./review-controller";

export function useReviewController(scope: string) {
  const controller = reviewController(scope);
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  return { controller, ...state };
}
