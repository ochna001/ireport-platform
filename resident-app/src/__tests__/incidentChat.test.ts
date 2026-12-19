import { createIncidentChatClient } from '../../lib/incidentChat';
import { filterResidentNotifications } from '../../lib/residentNotifications';

describe('incident conversation client', () => {
  const rpc = jest.fn();
  const client = createIncidentChatClient({ rpc } as any);
  beforeEach(() => rpc.mockReset());

  it('reads only the requested incident without supplying an impersonated actor', async () => {
    rpc.mockResolvedValue({ data: [{ id: 'chat:1', body: 'Reply' }], error: null });
    expect(await client.list('incident-a')).toEqual([{ id: 'chat:1', body: 'Reply' }]);
    expect(rpc).toHaveBeenCalledWith('get_incident_messages', { p_incident_id: 'incident-a' });
  });

  it('preserves the supplied idempotency key across a lost-response retry', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'Connection lost' } })
      .mockResolvedValueOnce({ data: { id: 'chat:1' }, error: null });
    await expect(client.send('incident-a', 'same-id', ' Hello ')).rejects.toThrow('Connection lost');
    await expect(client.send('incident-a', 'same-id', ' Hello ')).resolves.toEqual({ id: 'chat:1' });
    expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);
  });

  it('allows a photo-only message and never calls an AI worker', async () => {
    rpc.mockResolvedValue({ data: { id: 'chat:2' }, error: null });
    await client.send('incident-a', 'photo-id', '', ['https://example.org/photo.jpg']);
    expect(rpc).toHaveBeenCalledWith('send_incident_message', {
      p_incident_id: 'incident-a', p_client_message_id: 'photo-id', p_body: '',
      p_media_urls: ['https://example.org/photo.jpg'],
    });
  });

  it('rejects empty and oversized messages before sending', async () => {
    await expect(client.send('incident-a', 'id', '  ')).rejects.toThrow();
    await expect(client.send('incident-a', 'id', 'x'.repeat(2001))).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('keeps a dispatcher message even when its text mentions a pending incident', () => {
    expect(filterResidentNotifications([{
      id: 1, incident_id: 'incident-a', title: 'Dispatcher message',
      body: 'The request is pending. Can you confirm your landmark?', is_read: false,
      created_at: '2026-10-17T04:00:00Z',
    }])).toHaveLength(1);
  });
});
