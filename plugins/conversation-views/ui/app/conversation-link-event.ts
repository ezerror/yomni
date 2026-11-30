export const openConversationLinkEvent = "yomni.open-conversation-link";

let consumedLaunchSequence = -1;
export function claimConversationLinkLaunch(sequence: number): boolean {
  if (sequence <= consumedLaunchSequence) return false;
  consumedLaunchSequence = sequence;
  return true;
}
