import { ExtensionIcon } from "../plugins/ExtensionVisuals";
import deepwiki from "./assets/deepwiki.png";
import notion from "./assets/notion.png";
import tencentDocs from "./assets/tencent-docs.png";
import tencentMeeting from "./assets/tencent-meeting.png";
import yuque from "./assets/yuque.png";

import tencentLexiang from "./assets/tencent-lexiang.png";
import tencentWeiyun from "./assets/tencent-weiyun.png";
import didi from "./assets/didi.svg";
import tencentArdot from "./assets/tencent-ardot.png";
import youdaoNote from "./assets/youdao-note.png";
import openalex from "./assets/openalex.svg";
import dida365 from "./assets/dida365.png";
import dify from "./assets/dify.svg";

const brands: Readonly<Record<string, string>> = {
  "builtin:deepwiki": deepwiki,
  "builtin:notion": notion,
  "builtin:tencent-docs": tencentDocs,
  "builtin:tencent-meeting": tencentMeeting,
  "builtin:yuque": yuque,
  "builtin:tencent-lexiang": tencentLexiang,
  "builtin:tencent-weiyun": tencentWeiyun,
  "builtin:didi": didi,
  "builtin:tencent-ardot": tencentArdot,
  "builtin:youdao-note": youdaoNote,
  "builtin:openalex": openalex,
  "builtin:dida365": dida365,
  "builtin:dify": dify,
};

/** Bundled brand assets stay legible and available offline in either theme. */
export function ConnectorIcon({
  definitionId,
  icon,
  large = false,
}: {
  definitionId?: string | undefined;
  icon?: string | undefined;
  large?: boolean;
}) {
  const brand = definitionId ? brands[definitionId] : undefined;
  return (
    <span
      className={`connector-logo${brand ? " connector-logo-brand" : ""}${large ? " connector-logo-large" : ""}`}
      aria-hidden="true"
      data-brand={brand ? definitionId : undefined}
    >
      {brand ? (
        <img
          src={brand}
          alt=""
          width={large ? 40 : 30}
          height={large ? 40 : 30}
          draggable={false}
        />
      ) : (
        <ExtensionIcon kind="mcp" icon={icon} bare />
      )}
    </span>
  );
}
