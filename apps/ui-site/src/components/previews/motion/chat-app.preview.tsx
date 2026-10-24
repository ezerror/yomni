import { useUi } from "@pal/ui";
import ChatAppSample from "../../../ChatAppSample";
export default function ChatAppPreview() { const { locale } = useUi(); return <ChatAppSample locale={locale} />; }
