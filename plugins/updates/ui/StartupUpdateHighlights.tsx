import { useEffect, useState } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { UpdateHighlights } from "./update-highlights";

const releaseWithHighlights = "0.1.9";
const seenKey = `yomni.updates.highlights.${releaseWithHighlights}`;

export default function StartupUpdateHighlights({
  workspaceAvailable,
}: {
  workspaceAvailable?: boolean;
}) {
  const { updates } = useApplicationServices();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!workspaceAvailable) return;
    let active = true;
    void updates
      .snapshot()
      .then(({ currentVersion, installedUpdate }) => {
        if (
          !active ||
          currentVersion !== releaseWithHighlights ||
          !installedUpdate ||
          localStorage.getItem(seenKey)
        )
          return;
        localStorage.setItem(seenKey, "1");
        setOpen(true);
      })
      .catch((error) =>
        console.warn("Could not show update highlights", error),
      );
    return () => {
      active = false;
    };
  }, [updates, workspaceAvailable]);
  return open && workspaceAvailable ? (
    <UpdateHighlights onClose={() => setOpen(false)} />
  ) : null;
}
