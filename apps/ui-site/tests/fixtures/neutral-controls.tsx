import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Button,
  CapsuleButton,
  CapsuleGroup,
  Card,
  CatalogCard,
  ChatToolbarButton,
  Checkbox,
  ColorPicker,
  Combobox,
  ConversationList,
  Dialog,
  IconButton,
  Input,
  Menu,
  ModelCard,
  MultiSelect,
  PromptInputSurface,
  Select,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
  Textarea,
  UiProvider,
} from "@yomni/ui";
import { ReasoningEffortControl, type ReasoningEffort } from "@yomni/ui/agent";
import {
  Form,
  FormItem,
  SettingsPage,
  SettingsPanel,
} from "@yomni/ui/settings";
import { File } from "@yomni/ui/icons";
import css from "@yomni/ui/styles.css?inline";

function Preview() {
  const params = new URLSearchParams(location.search);
  const [theme, setTheme] = useState<"light" | "dark">(
    params.get("theme") === "dark" ? "dark" : "light",
  );
  const [accent, setAccent] = useState("#ef6624");
  const [value, setValue] = useState(""),
    [rich, setRich] = useState("");
  const [selected, setSelected] = useState("alpha");
  const [multiple, setMultiple] = useState<readonly string[]>(["alpha"]);
  const [enabled, setEnabled] = useState(true),
    [checked, setChecked] = useState(true);
  const [expanded, setExpanded] = useState(false),
    [dialog, setDialog] = useState(false);
  const [color, setColor] = useState("#3978F6");
  const [levels, setLevels] = useState<ReasoningEffort[]>(["low"]);
  const options = [
    { value: "alpha", label: "Alpha" },
    { value: "beta", label: "Beta" },
  ];
  return (
    <>
      <style>{css}</style>
      <UiProvider
        theme={theme}
        accent={accent}
        density="compact"
        locale="en"
        className={params.has("settings") ? "yomni-settings-codex" : ""}
        style={{
          background: "var(--yomni-page)",
          minHeight: "100vh",
          padding: 16,
        }}
      >
        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <Button
            onClick={() => setTheme(theme === "light" ? "dark" : "light")}
          >
            Toggle theme
          </Button>
          <Button
            onClick={() =>
              setAccent(accent === "#ef6624" ? "#2674d9" : "#ef6624")
            }
          >
            Toggle accent
          </Button>
        </div>
        {params.has("row") && (
          <SettingsPage title="General">
            <SettingsPanel title="Action approvals">
              <Form>
                <FormItem variant="inline" label="Tool approvals">
                  <Button
                    variant="outline"
                    size="small"
                    onClick={() => setDialog(true)}
                  >
                    Manage
                  </Button>
                </FormItem>
              </Form>
            </SettingsPanel>
          </SettingsPage>
        )}
        <main
          data-testid="controls"
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,290px),1fr))",
            gap: 16,
            alignItems: "start",
          }}
        >
          <section
            aria-label="Buttons"
            style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
          >
            <Button>Normal action</Button>
            <IconButton aria-label="Icon action">
              <File />
            </IconButton>
            <ChatToolbarButton aria-label="Chat icon action">
              <File />
            </ChatToolbarButton>
            <ChatToolbarButton>
              <File />
              Chat text action
            </ChatToolbarButton>
            <Menu label="More actions" items={[{ label: "Open file" }]} />
            <Button variant="primary">Primary action</Button>
            <Button disabled>Disabled action</Button>
            <CapsuleGroup aria-label="Toolbar">
              <CapsuleButton title="Toolbar action">
                <File />
              </CapsuleButton>
            </CapsuleGroup>
          </section>
          <Input label="Name" value={value} onChange={setValue} />
          <Input label="Invalid name" error="Required" />
          <Input
            label="Suggestions"
            value={value}
            onChange={setValue}
            suggestions={["Alpha", "Beta"]}
          />
          <Input
            label="Rich suggestions"
            value={rich}
            onChange={setRich}
            suggestions={options.map((item) => ({
              ...item,
              description: "Suggestion",
              icon: <File />,
            }))}
          />
          <Combobox
            label="Searchable choice"
            size="small"
            value={selected}
            onValueChange={setSelected}
            options={options}
          />
          <MultiSelect
            label="Multiple choices"
            size="small"
            value={multiple}
            onValueChange={setMultiple}
            options={options}
          />
          <Select
            label="Choice"
            value={selected}
            onValueChange={setSelected}
            options={options}
          />
          {params.has("descriptions") && (
            <section aria-label="Accessible field descriptions">
              <div id="name-context">Shown in the workspace</div>
              <Input
                label="Short name"
                error="Required"
                hint="Use a short name"
                aria-describedby="name-context"
              />
              <Textarea label="Notes" hint="Visible to project members" />
              <Select label="Empty choice" options={options} />
            </section>
          )}
          <section aria-label="Selection" style={{ display: "flex", gap: 16 }}>
            <Switch
              label="Enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
            <Checkbox
              label="Selected row"
              checked={checked}
              onCheckedChange={setChecked}
            />
          </section>
          <Tabs defaultValue="one" variant="segment">
            <TabsList aria-label="Sections">
              <TabsTrigger value="one">One</TabsTrigger>
              <TabsTrigger value="two">Two</TabsTrigger>
            </TabsList>
          </Tabs>
          <Tabs defaultValue="home" variant="underline">
            <TabsList aria-label="Navigation">
              <TabsTrigger value="home">Home</TabsTrigger>
              <TabsTrigger value="details">Details</TabsTrigger>
            </TabsList>
          </Tabs>
          <Card className="yomni-card-interactive">Interactive card</Card>
          <CatalogCard
            title="Catalog entry"
            description="Catalog content"
            icon={<File />}
            onOpen={() => setDialog(true)}
          />
          <ModelCard
            id="standard"
            title="Standard model"
            icon={<File />}
            enabled={enabled}
            onEnabledChange={setEnabled}
            expanded={expanded}
            onExpandedChange={setExpanded}
          >
            <Input label="Model details" />
          </ModelCard>
          <ModelCard
            id="compact"
            title="Compact model"
            density="compact"
            icon={<File />}
            enabled={enabled}
            onEnabledChange={setEnabled}
            expanded={expanded}
            onExpandedChange={setExpanded}
          >
            <Input label="Compact details" />
          </ModelCard>
          <ColorPicker label="Color" value={color} onChange={setColor} />
          <ReasoningEffortControl
            levels={levels}
            onChange={setLevels}
            options={["none", "low", "high"]}
          />
          <ConversationList
            groups={[
              {
                label: "Chats",
                items: [
                  { id: "one", title: "Selected conversation" },
                  { id: "two", title: "Other conversation" },
                ],
              },
            ]}
            activeId="one"
            onSelect={() => {}}
          />
          <PromptInputSurface>
            <textarea aria-label="Message" placeholder="Message" />
          </PromptInputSurface>
          <Button onClick={() => setDialog(true)}>Open confirmation</Button>
        </main>
        <output aria-label="Choice value">{selected}</output>
        <Dialog
          title="Confirm action"
          open={dialog}
          onOpenChange={setDialog}
          footer={
            <Button data-tone="danger" onClick={() => setDialog(false)}>
              Remove entry
            </Button>
          }
        >
          <Input label="Confirmation input" />
        </Dialog>
      </UiProvider>
    </>
  );
}
let mount = document.getElementById("root")!;
if (new URLSearchParams(location.search).has("shadow")) {
  const shadow = mount.attachShadow({ mode: "open" });
  mount = document.createElement("div");
  shadow.append(mount);
}
createRoot(mount).render(<Preview />);
