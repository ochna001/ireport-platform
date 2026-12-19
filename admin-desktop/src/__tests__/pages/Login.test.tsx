import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Login from '../../renderer/pages/Login';

describe('login keeps the backend session for AI requests', () => {
  const loginChief = vi.fn();
  const loginOfficer = vi.fn();
  const loginPin = vi.fn();
  beforeEach(() => {
    localStorage.clear();
    Object.assign(window.api, { loginChief, loginOfficer, loginPin, focusWindow: vi.fn().mockResolvedValue(undefined) });
    loginPin.mockResolvedValue({ success: true });
  });
  afterEach(cleanup);

  it.each([
    ['Agency Chief', 'Chief', loginChief, 'bfpchief'],
    ['Desk Officer', 'Desk Officer', loginOfficer, 'mdrrmodesk'],
  ])('retains a successful %s login instead of immediately logging it out', async (button, role, login, username) => {
    const profile = { id: 'officer-1', role, agency_id: 3, station_id: 7 };
    login.mockResolvedValue(profile);
    const onLogin = vi.fn();
    const { container } = render(<MemoryRouter><Login onLogin={onLogin} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${button}`) }));
    fireEvent.change(container.querySelector('input[autocomplete="username"]')!, { target: { value: ` ${username.toUpperCase()} ` } });
    fireEvent.change(container.querySelector('input[type="password"]')!, { target: { value: 'test-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(login).toHaveBeenCalledWith({ email: username, password: 'test-password' });
    expect(window.api.logout).not.toHaveBeenCalled();
    expect(loginPin).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('ireport_admin_current_user')!)).toEqual(profile);
  });

  it('starts a PIN session in the main process only after a valid PIN', async () => {
    const onLogin = vi.fn();
    render(<MemoryRouter><Login onLogin={onLogin} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /^Admin / }));
    fireEvent.change(screen.getByPlaceholderText('••••'), { target: { value: '0000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(loginPin).not.toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText('••••'), { target: { value: '1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(loginPin).toHaveBeenCalledOnce();
  });
});
