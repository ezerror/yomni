import { lazy, Suspense, type ComponentProps } from "react";

const MaterialFileIcon = lazy(() =>
  import("./file-icon.js").then((module) => ({ default: module.FileTypeIcon })),
);

/** Keep the full file associations and SVG catalog out of unused file surfaces. */
export function FileTypeIcon(
  props: ComponentProps<typeof import("./file-icon.js").FileTypeIcon>,
) {
  return (
    <Suspense
      fallback={
        <svg
          className="yomni-file-type-icon"
          width="16"
          height="16"
          aria-hidden="true"
        />
      }
    >
      <MaterialFileIcon {...props} />
    </Suspense>
  );
}
