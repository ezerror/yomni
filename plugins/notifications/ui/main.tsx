import { createRoot } from "react-dom/client";
import "@anypal/ui/styles.css";
import { NotificationOverlay } from "./notification-overlay";

const root = document.getElementById("root");
if (!root) throw new Error("Notification view root is missing");
createRoot(root).render(<NotificationOverlay />);
