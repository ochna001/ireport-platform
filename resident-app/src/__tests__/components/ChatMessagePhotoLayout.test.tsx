import { fireEvent, render } from '@testing-library/react-native';
import ChatMessage from '../../../components/chat/ChatMessage';

describe('ChatMessage photo layout', () => {
  it('renders a photo and its complete resident description together', () => {
    const description = 'A fallen tree is blocking part of the road. No one appears injured.';
    const view = render(
      <ChatMessage
        message={{
          id: 'photo-turn',
          role: 'user',
          text: description,
          imageUris: ['file:///incident.jpg'],
        }}
      />,
    );

    expect(view.getByText(description)).toBeTruthy();
    expect(view.getByLabelText('Open attached photo')).toBeTruthy();
  });

  it('shows quick replies with the latest assistant message and handles selection', () => {
    const onQuickReply = jest.fn();
    const quickReply = { id: 'retry', label: 'Try again', variant: 'primary' as const };
    const view = render(
      <ChatMessage
        message={{ id: 'assistant-reply', role: 'bot', text: 'I could not process that just now.' }}
        quickReplies={[quickReply]}
        onQuickReply={onQuickReply}
      />,
    );

    fireEvent.press(view.getByRole('button', { name: 'Try again' }));
    expect(onQuickReply).toHaveBeenCalledWith(quickReply);
  });
});
