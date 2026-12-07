import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AgentLaunchCatalogItem, ModelProfile, ModelSelection } from "@yomni/contracts";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { Button } from "@yomni/ui/primitives";
import { Download, Terminal } from "@yomni/ui/icons";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { tabChatOptions, tabLaunchRuntimes } from "./tab-launch-runtimes";

export function AgentInstallView({
  agent: initial, profiles, preferredModel, terminalAvailable, onChat, onTerminal, onSettings,
}: {
  agent: AgentLaunchCatalogItem;
  profiles: readonly ModelProfile[];
  preferredModel: ModelSelection;
  terminalAvailable: boolean;
  onChat(model: ModelSelection): void;
  onTerminal(agentId: string): void;
  onSettings(): void;
}) {
  const { t, i18n } = useTranslation("core");
  const { connections } = useApplicationServices();
  const [agent, setAgent] = useState(initial);
  const [installing, setInstalling] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(false);
  const model = agent.installed && agent.enabled
    ? tabChatOptions(agent, tabLaunchRuntimes(profiles), preferredModel).initialModel
    : undefined;

  useEffect(() => {
    mounted.current = true;
    void connections.launchCatalog({ refresh: true }).then(({ agents }) => {
      const entry = agents.find(({ id }) => id === initial.id);
      if (mounted.current && entry) setAgent(entry);
    }).catch(() => {});
    return () => { mounted.current = false; };
  }, [connections, initial.id]);

  async function install() {
    setInstalling(true);
    setFailed(false);
    try {
      const { agents } = await connections.installAgent(agent.id, i18n.resolvedLanguage ?? i18n.language);
      const entry = agents.find(({ id }) => id === agent.id);
      if (!mounted.current) return;
      if (!entry?.installed) throw new Error("Installation is unavailable");
      setAgent(entry);
      const selection = tabChatOptions(entry, tabLaunchRuntimes(profiles), preferredModel).initialModel;
      if (selection && entry.surface === "chat") onChat(selection);
      else if (terminalAvailable && entry.terminalReady && entry.surface === "terminal") onTerminal(entry.id);
    } catch (error) {
      if (mounted.current) {
        setFailed(!(error instanceof Error && "code" in error && error.code === "TASK_CANCELLED"));
      }
    } finally {
      if (mounted.current) setInstalling(false);
    }
  }

  const name = agent.name.replace(/\s+CLI$/i, "");
  const title = t(agent.installed ? "conversation.tabs.installReady" : "conversation.tabs.installTitle", { name });
  return (
    <section className="agent-install-view" aria-label={title}>
      <span className="agent-install-icon" aria-hidden="true">
        <ModelBrandIcon model={name} size={25} />
      </span>
      <h2>{title}</h2>
      {installing && <span role="status">{t("conversation.tabs.installingAgent", { name })}</span>}
      {failed && <span role="alert">{t("conversation.tabs.installAgentFailed")}</span>}
      {agent.installed && agent.terminalReady && !terminalAvailable && !model && (
        <span>{t("conversation.tabs.agentTerminalNeedsProject")}</span>
      )}
      <div className="agent-install-actions">
        {agent.installed ? (
          <>
            {model ? <Button onClick={() => onChat(model)}>{t("conversation.tabs.chatSurface")}</Button>
              : agent.surfaces.includes("chat") && <Button onClick={onSettings}>{t("conversation.tabs.connectForChat")}</Button>}
            {agent.terminalReady && terminalAvailable && <Button onClick={() => onTerminal(agent.id)}><Terminal size={15} />{t("conversation.tabs.terminalSurface")}</Button>}
          </>
        ) : (
          <>
            {agent.canInstall && <Button variant="primary" loading={installing} disabled={installing} onClick={() => void install()}>
              <Download size={15} />{t(failed ? "conversation.tabs.retryInstallAgent" : "conversation.tabs.installAgent", { name })}
            </Button>}
            {agent.installUrl && <Button variant="quiet" onClick={() => window.open(agent.installUrl, "_blank", "noopener,noreferrer")}>
              {t("conversation.tabs.installInstructions")}
            </Button>}
          </>
        )}
      </div>
    </section>
  );
}
