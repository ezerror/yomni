import { useSyncExternalStore } from "react";
import { reviewController } from "./review-controller";

// Activating a retained panel changes where navigation is delivered, but
// neither the target nor the presence of an open panel has to change.
export function useReviewNavigation(scope: string, presentationState?: Map<string, unknown>) {
  const controller = reviewController(scope, presentationState);
  const navigation = useSyncExternalStore(
    controller.subscribe,
    () => controller.getSnapshot().navigation,
  );
  return { controller, navigation };
}

export function useReviewPanelPresence(scope: string, presentationState?: Map<string, unknown>) {
  const controller = reviewController(scope, presentationState);
  const hasPanel = useSyncExternalStore(
    controller.subscribe,
    () => controller.getSnapshot().panels > 0,
  );
  return { controller, hasPanel };
}
