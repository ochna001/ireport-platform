import type { ChatMessageData } from '../components/chat/ChatMessage';

const RESTORE_EXCLUDED_CARD_KINDS = new Set(['submission_receipt', 'report_status']);

export function sanitizeGuidedIntakeDraftMessages(messages: ChatMessageData[]): ChatMessageData[] {
  return messages.filter((message) =>
    !message.id.startsWith('restore_') &&
    !RESTORE_EXCLUDED_CARD_KINDS.has(message.card?.kind || ''),
  );
}

export function selectGuidedIntakeMessages(
  messages: ChatMessageData[],
  options: { preserveBotReplies?: boolean; acceptedVideoUrls?: readonly string[] } = {},
): ChatMessageData[] {
  const preserveBotReplies = options.preserveBotReplies === true;
  const latestGuidance = [...messages].reverse().find((message) =>
    message.role === 'bot' &&
    message.type !== 'separator' &&
    !message.guestInfo &&
    message.card?.kind !== 'report_draft' &&
    message.card?.kind !== 'submission_receipt' &&
    message.card?.kind !== 'report_status' &&
    !/^Hi!|^Welcome back/i.test(message.text),
  );

  const hasGuidance = Boolean(latestGuidance);
  const visible = messages.filter((message) => {
    // A guided chat must remain a conversation: user turns are never hidden.
    if (message.role === 'user') return true;
    if (message.type === 'separator') return true;
    if (message.type === 'clarification') return true;
    if (message.guestInfo || message.type === 'error' || message.type === 'progress') return true;
    if (message.card?.kind === 'submission_receipt' || message.card?.kind === 'report_status') return true;
    // Agent K v2 replies are part of the conversation transcript. Keep them
    // all across draft restore instead of reducing the chat to the latest
    // guidance bubble.
    if (
      preserveBotReplies
      && message.role === 'bot'
      && !message.guestInfo
      && message.card?.kind !== 'report_draft'
      && !/^Hi!|^Welcome back/i.test(message.text)
    ) return true;
    if (message.id === latestGuidance?.id) return true;
    // Keep the initial assistant greeting visible on a fresh chat. Without
    // this fallback the redesigned screen renders an empty transcript.
    if (!hasGuidance && message.role === 'bot' && /^Hi!|^Welcome/i.test(message.text)) return true;
    return false;
  });

  // Older builds persisted the accepted clip after the draft reply. Repair
  // that presentation only when the active draft already contains the clip;
  // leave unaccepted uploads and ordinary later resident turns in place.
  const last = visible[visible.length - 1];
  if (last?.role === 'user' && last.videoUri && options.acceptedVideoUrls?.includes(last.videoUri)) {
    const reply = [...visible].reverse().find((item) => item.role === 'bot' && !item.guestInfo
      && !['error', 'progress', 'separator'].includes(item.type || ''));
    const index = reply ? visible.indexOf(reply) : -1;
    const boundary = visible.map(item => item.type).lastIndexOf('separator');
    if (index > boundary) return [...visible.slice(0, index), last, ...visible.slice(index, -1)];
  }
  return visible;
}

export function collectUniqueImageUris(messages: ChatMessageData[], ...sources: string[][]): string[] {
  const uris = [
    ...sources.flat(),
    ...messages.flatMap((message) => message.imageUris || (message.imageUri ? [message.imageUri] : [])),
  ];

  return [...new Set(uris.filter((uri): uri is string => Boolean(uri?.trim())))];
}
