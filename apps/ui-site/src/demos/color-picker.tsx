import { useState } from "react";
import { ColorPicker } from "@anypal/ui";

export default function ColorPickerDemo() {
  const [color, setColor] = useState("#3978F6");
  return <ColorPicker label="主题色" value={color} onChange={setColor} />;
}
