import { useState } from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@yomni/contracts";
import { DialogNotice } from "@yomni/ui/dialog";
import { Button } from "@yomni/ui/primitives";
import { requestSettingsNavigation } from "@yomni/ui/settings";
import { useApplicationContributions } from "@yomni/ui-runtime";

const copy = {
  en: {
    loading: "Loading settings…",
    unavailable:
      "Tool settings are unavailable. Check that the provider is enabled, then try again.",
    untitled: "Settings",
  },
  zh: {
    loading: "正在加载设置…",
    unavailable: "工具设置暂时不可用。请确认提供方已启用后重试。",
    untitled: "设置",
  },
};

export function ToolSetupSettings({
  owner,
  page,
  projectId,
  sessionId,
  onClose,
}: {
  owner: string;
  page: string;
  projectId?: string | undefined;
  sessionId?: string | undefined;
  onClose?: (() => void) | undefined;
}) {
  const { i18n } = useTranslation();
  const locale = i18n.language;
  const text = copy[locale.startsWith("zh") ? "zh" : "en"];
  const sections = useApplicationContributions({
    slot: "yomni.settings.sections",
    context: {
      locale,
      ...(projectId ? { projectId } : {}),
      ...(sessionId ? { sessionId } : {}),
    },
    select: (item) => item.owner === owner,
  });
  const [sectionId, setSectionId] = useState<string>();
  const [sectionPage, setSectionPage] = useState<string>();
  if (sections.error || (sections.ready && !sections.items.length))
    return <DialogNotice tone="error">{text.unavailable}</DialogNotice>;
  if (!sections.ready) return <p role="status">{text.loading}</p>;
  const section =
    sections.items.length === 1
      ? sections.items[0]
      : sections.items.find((item) => item.id === sectionId);
  if (section) {
    return sections.render([section], {
      locale,
      projectId,
      sessionId,
      initialPage: sectionPage ?? page,
      onNavigateSettings: (next: string, target?: string) => {
        const destination = sections.items.find((item) => {
          const props = item.content.props as
            | { sectionId?: string }
            | undefined;
          return (props?.sectionId ?? item.id) === next;
        });
        if (!destination || destination === section) return;
        requestSettingsNavigation(() => {
          setSectionId(destination.id);
          setSectionPage(target);
        });
      },
      onClose,
    });
  }
  return sections.items.map((item) => (
    <Button
      key={item.id}
      variant="outline"
      onClick={() => setSectionId(item.id)}
    >
      {localizeMetadata(
        item.content as {
          title: string;
          locales?: Readonly<Record<string, { title?: string }>>;
        },
        locale,
      ).title || text.untitled}
    </Button>
  ));
}
