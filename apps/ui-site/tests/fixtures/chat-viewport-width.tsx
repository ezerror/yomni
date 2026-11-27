import { createRoot } from "react-dom/client";
import { UiProvider } from "@yomni/ui";
import { ChatComposerDock, ChatMessageList } from "@yomni/ui/chat";
import { MessageScroller } from "@yomni/ui/message-scroller";
import "@yomni/ui/styles.css";
import "../../../../plugins/workbench/src/frontend/app/appearance.css";
import "../../../../plugins/conversation-views/ui/features/chat/messages.css";

createRoot(document.getElementById("root")!).render(
  <UiProvider>
    <div className="desktop-appearance">
      <section className="workspace">
        <MessageScroller
          className="conversation-scroller"
          style={{ height: 200 }}
          viewportClassName="messages"
          viewportWidthScope=".workspace"
        >
          <ChatMessageList className="standard-conversation">
            <article style={{ minHeight: 500 }}>Recorded conversation</article>
          </ChatMessageList>
        </MessageScroller>
        <ChatComposerDock className="composer-with-accessory" />
      </section>
    </div>
  </UiProvider>,
);
