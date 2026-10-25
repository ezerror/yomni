import React from "react";
import type { PluginSurfaceSnapshot } from "@anypal/contracts";
import { ReviewDiff } from "./diff/ReviewDiff";
import type { ReviewDiffFile } from "./diff/diff-model";
import { reviewTranslator } from "../src/i18n";

export function ReviewHoverPreview({
  snapshot,
}: {
  snapshot: PluginSurfaceSnapshot;
}) {
  const t = reviewTranslator(snapshot.locale);
  const file = (
    snapshot.view.data as {
      selected?: ReviewDiffFile & { added: number; removed: number };
    }
  ).selected;
  return (
    <section
      className="review-hover-preview"
      aria-label={t("review.file.diff")}
    >
      {file && (
        <header>
          <span className="review-hover-path">
            {file.path.replaceAll("\\", "/")}
          </span>
          <span className="review-hover-counts">
            <span className="review-hover-added">+{file.added}</span>
            <span className="review-hover-removed">−{file.removed}</span>
          </span>
        </header>
      )}
      <div className="review-hover-body">
        {!file || file.unavailable ? (
          <p>{t("review.unavailable.text")}</p>
        ) : (
          <ReviewDiff
            file={file}
            split={false}
            dark={snapshot.theme?.mode === "dark"}
            words={false}
            full={false}
            whitespace={false}
            label={t("review.file.diff")}
          />
        )}
      </div>
    </section>
  );
}
