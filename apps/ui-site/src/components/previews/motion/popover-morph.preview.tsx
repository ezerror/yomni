import { useRef, useState } from "react";
import { PopoverMorph } from "@anypal/ui";

export default function PopoverMorphPreview() {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <><button ref={ref} type="button" onClick={() => setOpen(!open)}>打开弹层</button><PopoverMorph open={open} onOpenChange={setOpen} anchor={ref.current}><div style={{ padding: 18 }}>从触发按钮展开的弹层</div></PopoverMorph></>;
}
