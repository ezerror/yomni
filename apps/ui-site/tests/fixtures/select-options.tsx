import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Select } from "@yomni/ui/primitives";
import { UiProvider } from "@yomni/ui/provider";
import "@yomni/ui/styles.css";

const options = [
  { value: "a", label: "Alpha", icon: <i data-icon="alpha" /> },
  { value: "b", label: "Bravo", disabled: true },
  { value: "c", label: "Charlie", description: "Third choice" },
];

function Controls() {
  const [value, setValue] = useState("a");
  const [open, setOpen] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const node = form.current!;
    node.dataset.initialLabel =
      node.querySelector('[role="combobox"]')?.textContent ?? "";
  }, []);
  return (
    <UiProvider theme="dark" locale="en">
      <form
        ref={form}
        onChange={(event) => {
          event.currentTarget.dataset.changed = (
            event.target as HTMLSelectElement
          ).value;
        }}
        style={{ width: 260, padding: 24 }}
      >
        <Select
          label="Controlled"
          value={value}
          options={options}
          onValueChange={setValue}
        />
        <Select label="Default" defaultValue="c" options={options} />
        <Select
          label="External"
          open={open}
          onOpenChange={setOpen}
          value={value}
          options={options}
          onValueChange={setValue}
        />
        <Button type="button" onClick={() => setOpen(true)}>
          Show options
        </Button>
        <Button type="button" onClick={() => setValue("c")}>
          Use Charlie
        </Button>
        <Button type="reset">Reset</Button>
      </form>
    </UiProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Controls />);
