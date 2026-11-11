import { useState } from "react";
import { RequestHeadersEditor } from "@yomni/ui";

export default function RequestHeadersPreview() {
  const [headers, setHeaders] = useState<Record<string, string>>({ "X-Request-ID": "Yomni-{{session_id}}" });
  return <div style={{ width: "min(640px, 100%)" }}><RequestHeadersEditor value={headers} onChange={setHeaders} /></div>;
}
