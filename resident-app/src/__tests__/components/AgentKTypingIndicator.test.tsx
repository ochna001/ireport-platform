import { render } from '@testing-library/react-native';
import { AgentKTypingIndicator } from '../../../components/chat/ChatMessage';

describe('AgentKTypingIndicator', () => {
  it('shows the Agent K activity row with accessible processing copy', () => {
    const view = render(<AgentKTypingIndicator />);

    expect(view.getByTestId('agent-k-typing-indicator')).toBeTruthy();
    expect(view.getByLabelText('Reviewing your report…')).toBeTruthy();
    expect(view.getByText('Reviewing your report…')).toBeTruthy();
    // The dots are intentionally hidden from accessibility. Inspect the rendered
    // tree rather than querying through the accessibility-filtered test API.
    const tree = JSON.stringify(view.toJSON());
    expect(tree).toContain('agent-k-avatar');
    expect(tree).toContain('"K"');
    expect(tree).toContain('agent-k-typing-dot-1');
    expect(tree).toContain('agent-k-typing-dot-2');
    expect(tree).toContain('agent-k-typing-dot-3');
  });
});
