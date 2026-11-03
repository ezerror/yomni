import { useState } from "react";
import { panelIcon } from "./panel-icons";
import { PierreFileIcon } from "@anypal/ui/files";
import type { PanelTab } from "./PanelProvider";

export function PanelTabIcon({
  tab,
  launcher,
}: {
  tab: PanelTab;
  launcher?:
    | { icon?: string; image?: string; contentIcon?: "file" }
    | undefined;
}) {
  const [failedImage, setFailedImage] = useState<string>();
  const fileName =
    launcher?.contentIcon === "file" ? tab.contentTitle : undefined;
  const image = tab.icon || (fileName ? undefined : launcher?.image);
  if (image && image !== failedImage) {
    return (
      <img
        draggable={false}
        src={image}
        width={16}
        height={16}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailedImage(image)}
      />
    );
  }
  if (fileName) {
    return <PierreFileIcon path={fileName} />;
  }
  const Icon = panelIcon(launcher?.icon);
  return <Icon size={16} />;
}
