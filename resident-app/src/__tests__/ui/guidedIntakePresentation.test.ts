import type { ChatMessageData } from '../../../components/chat/ChatMessage';
import {
  collectUniqueImageUris,
  sanitizeGuidedIntakeDraftMessages,
  selectGuidedIntakeMessages,
} from '../../../lib/guidedIntakePresentation';

const message = (overrides: Partial<ChatMessageData>): ChatMessageData => ({
  id: 'message',
  role: 'bot',
  text: '',
  ...overrides,
});

describe('guided intake presentation', () => {
  it('restores an unfinished draft without status, receipt, or restore presentation', () => {
    const restored = sanitizeGuidedIntakeDraftMessages([
      message({ id: 'user_1', role: 'user', text: 'A truck is burning' }),
      message({ id: 'restore_guest', text: 'Welcome back' }),
      message({ id: 'receipt', card: { kind: 'submission_receipt', agency: '', agencyKey: '', incidentType: 'fire', severity: 4 } }),
      message({ id: 'status', card: { kind: 'report_status', agency: '', agencyKey: '', incidentType: 'fire', severity: 4 } }),
      message({ id: 'guidance', text: 'Is anyone hurt or trapped?' }),
    ]);

    expect(restored.map((item) => item.id)).toEqual(['user_1', 'guidance']);
  });

  it('keeps explicit status and receipt cards visible only when they exist in the live context', () => {
    const selected = selectGuidedIntakeMessages([
      message({ id: 'old-guidance', text: 'Old prompt' }),
      message({ id: 'status', card: { kind: 'report_status', agency: 'BFP', agencyKey: 'bfp', incidentType: 'fire', severity: 4 } }),
      message({ id: 'latest-guidance', text: 'Latest prompt' }),
    ]);

    expect(selected.map((item) => item.id)).toEqual(['status', 'latest-guidance']);
  });

  it('preserves every Agent K v2 reply in the transcript', () => {
    const selected = selectGuidedIntakeMessages([
      message({ id: 'user_1', role: 'user', text: 'Paano mag-report?' }),
      message({ id: 'reply_1', text: 'Maaari kang magpadala ng larawan o ilarawan ang nangyari.' }),
      message({ id: 'user_2', role: 'user', text: 'Ano ang mangyayari pagkatapos?' }),
      message({ id: 'reply_2', text: 'Susuriin ko ang detalye at ipapakita ko muna ang report bago ipadala.' }),
    ], { preserveBotReplies: true });

    expect(selected.map((item) => item.id)).toEqual(['user_1', 'reply_1', 'user_2', 'reply_2']);
  });

  it('keeps user turns and the initial greeting so chat never appears empty', () => {
    const selected = selectGuidedIntakeMessages([
      message({ id: 'greeting', text: "Hi! I'm your iReport assistant." }),
      message({ id: 'user_1', role: 'user', text: 'There is smoke near the road.' }),
    ]);

    expect(selected.map((item) => item.id)).toEqual(['greeting', 'user_1']);
  });

  it('keeps the visible new-report boundary in the transcript', () => {
    const selected = selectGuidedIntakeMessages([
      message({ id: 'old-user', role: 'user', text: 'Earlier report' }),
      message({ id: 'boundary', text: 'New report', type: 'separator' }),
      message({ id: 'new-user', role: 'user', text: 'New photo attached' }),
    ]);

    expect(selected.map((item) => item.id)).toEqual(['old-user', 'boundary', 'new-user']);
  });

  it('keeps every explicit clarification question with the user replies', () => {
    const selected = selectGuidedIntakeMessages([
      message({ id: 'question_1', text: 'Where is the tree?', type: 'clarification' }),
      message({ id: 'answer_1', role: 'user', text: 'Near the market.' }),
      message({ id: 'question_2', text: 'Is anyone under it?', type: 'clarification' }),
      message({ id: 'answer_2', role: 'user', text: 'There is a person under the tree.' }),
    ]);

    expect(selected.map((item) => item.id)).toEqual([
      'question_1',
      'answer_1',
      'question_2',
      'answer_2',
    ]);
  });

  it('deduplicates images and selects stable media order', () => {
    const uris = collectUniqueImageUris(
      [message({ id: 'photo', imageUris: ['file:///a.jpg', 'file:///b.jpg'] })],
      ['file:///a.jpg'],
      ['https://cdn.example/c.jpg', ''],
    );

    expect(uris).toEqual(['file:///a.jpg', 'https://cdn.example/c.jpg', 'file:///b.jpg']);
  });

  it('repairs a restored accepted clip that an older build placed below the updated draft', () => {
    const messages = [
      message({ id: 'photo', role: 'user', imageUri: 'file:///photo.jpg' }),
      message({ id: 'draft', text: 'Updated draft. Attachments: 2' }),
      message({ id: 'video', role: 'user', text: 'Video attached', videoUri: 'https://cdn.example/clip.mp4' }),
    ];
    const selected = selectGuidedIntakeMessages(messages, {
      preserveBotReplies: true, acceptedVideoUrls: ['https://cdn.example/clip.mp4'],
    });
    expect(selected.map(item => item.id)).toEqual(['photo', 'video', 'draft']);
    expect(messages.map(item => item.id)).toEqual(['photo', 'draft', 'video']);
  });

  it('does not move an unaccepted clip ahead of an earlier reply', () => {
    const messages = [
      message({ id: 'earlier', text: 'Earlier draft' }),
      message({ id: 'video', role: 'user', videoUri: 'https://cdn.example/pending.mp4' }),
    ];
    expect(selectGuidedIntakeMessages(messages, { preserveBotReplies: true, acceptedVideoUrls: [] })
      .map(item => item.id)).toEqual(['earlier', 'video']);
  });

  it('never moves a clip across a new-report boundary', () => {
    const messages = [
      message({ id: 'old', text: 'Previous report' }),
      message({ id: 'boundary', type: 'separator', text: 'New report' }),
      message({ id: 'video', role: 'user', videoUri: 'https://cdn.example/clip.mp4' }),
    ];
    expect(selectGuidedIntakeMessages(messages, {
      preserveBotReplies: true, acceptedVideoUrls: ['https://cdn.example/clip.mp4'],
    }).map(item => item.id)).toEqual(['old', 'boundary', 'video']);
  });
});
