import { Mic } from "@modera/ui/icons";
import type { AudioPreview } from "./PluginAudioInput";

export function PluginAudioDraft({
  voice,
  zh,
}: {
  voice: AudioPreview | null;
  zh: boolean;
}) {
  if (!voice || (!voice.text && !voice.notice)) return null;
  return (
    <div
      className="composer-voice-draft"
      aria-label={zh ? "语音草稿" : "Voice draft"}
    >
      <span className="composer-voice-label">
        <Mic size={13} aria-hidden="true" />
        {zh ? "语音草稿" : "Voice draft"}
      </span>
      {voice.text && <div className="composer-voice-text">{voice.text}</div>}
      {voice.notice && <small role="status">{voice.notice}</small>}
    </div>
  );
}
