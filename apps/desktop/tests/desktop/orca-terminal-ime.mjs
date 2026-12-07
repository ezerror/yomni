const composition = (type, data = "") => [type, data];
const write = (value, caret) => ["value", { value, caret }];
const input = (data, inputType = "insertText") => [
  "input",
  { data, inputType },
];
const down = (key, code, keyCode, isComposing = false, timeStamp) => [
  "keydown",
  { key, code, keyCode, isComposing, timeStamp },
];
const press = (key) => ["keypress", key];
const tick = ["tick"];
const start = (text) => [
  composition("compositionstart"),
  composition("compositionupdate", text),
  write(text),
];
const beginIbus = (prefix, text) => [
  write(prefix, prefix.length),
  composition("compositionstart"),
  down("Process", "KeyG", 229),
  composition("compositionupdate", text),
  write(prefix + text),
  input(text, "insertCompositionText"),
];
const endIbus = (prefix) => [
  composition("compositionupdate"),
  write(prefix),
  input(null, "deleteContentBackward"),
  composition("compositionend"),
];
const commitIbus = (prefix, text) => [
  ...beginIbus(prefix, text),
  ...endIbus(prefix),
  press(text),
  write(prefix + text),
  input(text),
];
const enter = down("Enter", "Enter", 13);

export const standaloneImeBackspace = [
  write("테", 1),
  down("Process", "Backspace", 229),
  write("", 0),
];

// Replay the original browser event sequences through the shipped terminal and a real PTY.
export const imeCases = [
  {
    line: 139,
    id: "terminal-ime-hangul-ascii",
    expected: "한a",
    events: [
      ...start("한"),
      composition("compositionupdate", "a"),
      write("한a"),
      input("a"),
      composition("compositionend", "a"),
    ],
  },
  {
    line: 153,
    id: "terminal-ime-chinese-candidate",
    expected: "你",
    events: [
      ...start("ni"),
      composition("compositionend", "你"),
      write("你"),
      input("你"),
    ],
  },
  {
    line: 168,
    id: "terminal-ime-no-stale-transaction",
    expected: "테a스\r",
    events: [
      ...beginIbus("", "테"),
      composition("compositionend", "테"),
      down("a", "KeyA", 65),
      down("Process", "KeyR", 229),
      write("테", 1),
      composition("compositionstart"),
      composition("compositionupdate", "스"),
      write("테스"),
      input("스", "insertCompositionText"),
      ...endIbus("테"),
      write("테스"),
      input("스"),
      enter,
    ],
  },
  {
    line: 186,
    id: "terminal-ime-screen-reader-caret",
    screenReader: true,
    expected: "一",
    events: [
      write("一二", 1),
      composition("compositionstart"),
      composition("compositionupdate", "一"),
      write("一一二", 2),
      composition("compositionend", "一"),
      input("一"),
    ],
  },
  {
    line: 203,
    id: "terminal-ime-repeated-syllables",
    expected: "가가\r",
    events: [...commitIbus("", "가"), ...commitIbus("가", "가"), enter],
  },
  {
    line: 215,
    id: "terminal-ime-immediate-restart",
    expected: "日本本",
    events: [
      ...start("日本"),
      tick,
      composition("compositionend", "日本"),
      write("日本", 2),
      composition("compositionstart"),
      composition("compositionupdate", "本"),
      write("日本本", 3),
      composition("compositionend", "本"),
    ],
  },
  {
    line: 233,
    id: "terminal-ime-disposal",
    expected: "",
    dispose: true,
    events: [...start("한"), composition("compositionend", "한")],
  },
  {
    line: 245,
    id: "terminal-ime-multiple-keypresses",
    expected: "한ab",
    events: [
      ...start("한"),
      tick,
      composition("compositionend"),
      press("a"),
      press("b"),
      write("한a"),
    ],
  },
  {
    line: 260,
    id: "terminal-ime-source-switch-cancel",
    expected: "한",
    events: [
      ...start("한"),
      tick,
      down("Escape", "Escape", 229, true, 100),
      composition("compositionend", "한"),
      down("Escape", "Escape", 27, false, 100),
      tick,
      write(""),
      ...start("한"),
      tick,
      composition("compositionend", "한"),
    ],
  },
  {
    line: 282,
    id: "terminal-ime-commit-before-escape",
    expected: "日本語\x1b",
    events: [
      ...start("日本語"),
      tick,
      composition("compositionend", "日本語"),
      down("Escape", "Escape", 27),
    ],
  },
];

export function replayIme(textarea, { events, dispose }) {
  return textarea.evaluate(
    async (target, { events, dispose }) => {
      for (const [type, data] of events) {
        if (type === "value") {
          target.value = data.value;
          if (data.caret !== undefined)
            target.setSelectionRange(data.caret, data.caret);
        } else if (type === "tick") {
          await new Promise((resolve) => setTimeout(resolve, 0));
        } else if (type === "input") {
          target.dispatchEvent(
            new InputEvent(type, { ...data, bubbles: true, composed: true }),
          );
        } else if (type === "keydown" || type === "keypress") {
          const options =
            type === "keydown"
              ? data
              : { key: data, charCode: data.charCodeAt(0) };
          const event = new KeyboardEvent(type, {
            ...options,
            bubbles: true,
            cancelable: true,
          });
          for (const key of ["keyCode", "charCode", "timeStamp"]) {
            if (options[key] !== undefined)
              Object.defineProperty(event, key, { value: options[key] });
          }
          target.dispatchEvent(event);
        } else {
          target.dispatchEvent(
            new CompositionEvent(type, { data, bubbles: true }),
          );
        }
      }
      if (dispose) {
        const close = document.querySelector(
          '.conversation-tabs .yomni-panel-dock-tab.is-active button[aria-label="Close panel tab"]',
        );
        if (!close)
          throw new Error("The active terminal tab has no close button");
        close.click();
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    { events, dispose },
  );
}

export async function commitChromiumImeCandidate(page, textarea, checkPreedit) {
  await textarea.evaluate((element) => {
    element.value = "";
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.imeSetComposition", {
      text: "nihao",
      selectionStart: 5,
      selectionEnd: 5,
    });
    await checkPreedit();
    await cdp.send("Input.insertText", { text: "你好" });
  } finally {
    await cdp.detach();
  }
}
