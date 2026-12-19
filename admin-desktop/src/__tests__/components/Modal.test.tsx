import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Modal } from '../../renderer/components/ui';

function TypingModal() {
  const [password, setPassword] = useState('');

  return (
    <Modal isOpen onClose={() => {}} title="Reset Password">
      <label htmlFor="new-password">New Password</label>
      <input
        id="new-password"
        type="password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
    </Modal>
  );
}

describe('Modal', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps focus in a controlled input when typing re-renders the modal', () => {
    vi.useFakeTimers();
    render(<TypingModal />);

    act(() => vi.runOnlyPendingTimers());

    const passwordInput = screen.getByLabelText('New Password');
    passwordInput.focus();
    fireEvent.change(passwordInput, { target: { value: 'A' } });

    act(() => vi.runOnlyPendingTimers());

    expect(document.activeElement).toBe(passwordInput);
    expect((passwordInput as HTMLInputElement).value).toBe('A');
  });
});
