import { createRoot } from "react-dom/client";
import { SessionHistory } from "./session-history";
import "@yomni/ui/styles.css";
import "./surface.css";

createRoot(document.getElementById("root")!).render(<SessionHistory />);
