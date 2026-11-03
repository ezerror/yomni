import "./styles.css";

// The native window and theme remain visible while application contributions arrive.
void import("./application").catch(console.error);
