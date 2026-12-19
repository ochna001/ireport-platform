import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import IncidentConversation from '../../renderer/components/IncidentConversation';

const residentMessage = { id: 'chat:1', body: 'We are at the front gate.', media_urls: [], sender_role: 'resident', sender_id: 'resident', created_at: '2026-10-17T04:00:00Z', legacy: false };

describe('IncidentConversation', () => {
  let getMessages: ReturnType<typeof vi.fn>;
  let sendMessage: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    getMessages = vi.fn().mockResolvedValue([residentMessage]);
    sendMessage = vi.fn().mockResolvedValue({ ...residentMessage, id: 'chat:2', body: 'Stay available for our update.', sender_role: 'dispatcher' });
    Object.assign(window.api, { getIncidentMessages: getMessages, sendIncidentMessage: sendMessage });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('previews a legacy follow-up photo embedded in the update text', async () => {
    const url = 'https://files.example.test/evidence.jpg?token=example';
    getMessages.mockResolvedValue([{ ...residentMessage, legacy: true, body: `Please send help.\nAttached follow-up evidence: ${url}` }]);
    render(<IncidentConversation incidentId="incident-a" actorId="dispatcher" reporterId="resident" />);
    expect(await screen.findByRole('img', { name: 'Conversation attachment' })).toHaveAttribute('src', url);
    expect(screen.getByRole('link', { name: 'Open conversation attachment' })).toHaveAttribute('href', url);
    expect(screen.getByText(/Please send help/)).toBeInTheDocument();
    expect(screen.queryByText(url)).not.toBeInTheDocument();
  });

  it('keeps ordinary links and renders an attachment only once when also present in media_urls', async () => {
    const url = 'https://files.example.test/evidence.png';
    getMessages.mockResolvedValue([{ ...residentMessage, body: `Photo: ${url}. Details: https://example.test/details`, media_urls: [url] }]);
    render(<IncidentConversation incidentId="incident-a" actorId="dispatcher" reporterId="resident" />);
    await screen.findByRole('img', { name: 'Conversation attachment' });
    expect(screen.getAllByRole('img', { name: 'Conversation attachment' })).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'https://example.test/details' })).toHaveAttribute('href', 'https://example.test/details');
  });

  it('shows provenance on both conversation photos and legacy follow-up photo links', async () => {
    const chatUrl = 'https://files.example.test/chat.jpg';
    const followupUrl = 'https://files.example.test/followup.jpg';
    getMessages.mockResolvedValue([
      { ...residentMessage, media_urls: [chatUrl], photo_provenance_by_url: {
        [chatUrl]: { photo_source: 'gallery', captured_at: '2026-10-17T03:50:00Z', gallery_upload_reason: 'witness' },
      } },
      { ...residentMessage, id: 'update:1', legacy: true, body: `Attached follow-up evidence: ${followupUrl}`,
        photo_provenance_by_url: { [followupUrl]: { photo_source: 'gallery', gallery_upload_reason: 'cctv_dashcam' } } },
    ]);
    render(<IncidentConversation incidentId="incident-a" actorId="dispatcher" reporterId="resident" />);
    expect((await screen.findByText('Gallery · Recent')).closest('a')).toHaveAttribute('href', chatUrl);
    expect(screen.getByText(/From a witness or family member/)).toBeVisible();
    expect(screen.getByText('Gallery · Old / No metadata').closest('a')).toHaveAttribute('href', followupUrl);
    expect(screen.getByText(/CCTV or dashcam/)).toBeVisible();
  });

  it('shows incident history and sends directly without an AI turn', async () => {
    render(<IncidentConversation incidentId="incident-a" actorId="dispatcher" reporterId="resident" />);
    await screen.findByText('We are at the front gate.');
    fireEvent.change(screen.getByLabelText('Message to resident'), { target: { value: 'Stay available for our update.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('Stay available for our update.');
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ incidentId: 'incident-a', actorId: 'dispatcher', body: 'Stay available for our update.' }));
    expect(screen.getByLabelText('Message to resident')).toHaveValue('');
  });

  it('keeps the draft and message identifier after failure so retries cannot duplicate delivery', async () => {
    sendMessage.mockRejectedValueOnce(new Error('Connection lost'));
    render(<IncidentConversation incidentId="incident-a" actorId="dispatcher" reporterId="resident" />);
    await screen.findByText('We are at the front gate.');
    const input = screen.getByLabelText('Message to resident');
    fireEvent.change(input, { target: { value: 'Stay available for our update.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('alert');
    expect(input).toHaveValue('Stay available for our update.');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(input).toHaveValue(''));
    expect(sendMessage.mock.calls[0][0].clientMessageId).toBe(sendMessage.mock.calls[1][0].clientMessageId);
  });

  it('refreshes incoming replies independently of the model service', async () => {
    vi.useFakeTimers();
    render(<IncidentConversation incidentId="incident-a" actorId="dispatcher" reporterId="resident" />);
    await act(async () => { await Promise.resolve(); });
    getMessages.mockResolvedValue([residentMessage, { ...residentMessage, id: 'chat:3', body: 'The gate is blue.' }]);
    await act(async () => { vi.advanceTimersByTime(4000); await Promise.resolve(); });
    expect(screen.getByText('The gate is blue.')).toBeInTheDocument();
  });

  it('does not expose a composer for a report without a linked resident', () => {
    render(<IncidentConversation incidentId="incident-a" actorId="dispatcher" reporterId={null} />);
    expect(screen.getByText(/no linked resident account/)).toBeInTheDocument();
    expect(getMessages).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Message to resident')).not.toBeInTheDocument();
  });

  it('preserves a prepared draft that exceeds the message limit and requires editing before sending', async () => {
    const draft = 'Existing draft. '.repeat(150);
    render(<IncidentConversation incidentId="incident-a" actorId="dispatcher" reporterId="resident" draft={draft} />);
    await screen.findByText('We are at the front gate.');
    expect(screen.getByLabelText('Message to resident')).toHaveValue(draft);
    expect(screen.getByRole('button', {name:'Send'})).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Shorten it to 2,000 characters');
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
