import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import DemoDatasetSettings from '../../renderer/components/DemoDatasetSettings';
import type { DemoDatasetStage } from '../../main/demoDatasetSwitch';

afterEach(cleanup);

it('keeps the card visible and explains when an Admin PIN session is required', async () => {
  Object.assign(window.api, { getDemoDatasetStatus: vi.fn().mockResolvedValue(null) });
  render(<DemoDatasetSettings />);
  expect(screen.getByRole('heading', { name: 'Shared dataset' })).toBeVisible();
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign out and sign in through Admin Login');
  expect(screen.queryByRole('button', { name: /^Switch to/ })).not.toBeInTheDocument();
});

it('requires a refresh after a stale dataset switch and then offers the correct destination', async () => {
  const counts = { incidents: 0, residents: 0, field_officers: 0 };
  const getStatus = vi.fn()
    .mockResolvedValueOnce({ active: 'demo', counts })
    .mockResolvedValueOnce({ active: 'old', counts: { ...counts, incidents: 259 } });
  const switchDataset = vi.fn().mockRejectedValue(new Error('The active dataset changed.'));
  Object.assign(window.api, { getDemoDatasetStatus: getStatus, switchDemoDataset: switchDataset });

  render(<DemoDatasetSettings />);
  const old = await screen.findByRole('button', { name: 'Switch to Old records' });
  fireEvent.click(old);
  expect(await screen.findByRole('alert')).toHaveTextContent('The active dataset changed.');
  expect(switchDataset).toHaveBeenCalledWith({ expected: 'demo', target: 'old' });
  expect(old).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Refresh dataset' }));
  expect(await screen.findByRole('button', { name: 'Switch to Demo dataset' })).toBeEnabled();
  expect(screen.getByText('Old records active')).toBeInTheDocument();
});

it.each(['demo', 'old'])('offers reset only when Demo is active (%s)', async active => {
  const reset = vi.fn().mockResolvedValue(null);
  Object.assign(window.api, {
    getDemoDatasetStatus: vi.fn().mockResolvedValue({ active, canResetDemo: true, counts: { incidents: 4, residents: 0, field_officers: 3 } }),
    resetDemoDataset: reset,
  });
  await act(async () => render(<DemoDatasetSettings />));
  if (active === 'demo') {
    const button = await screen.findByRole('button', { name: 'Reset Demo' });
    await act(async () => { fireEvent.click(button); });
    expect(reset).toHaveBeenCalledTimes(1);
  } else {
    expect(screen.queryByRole('button', { name: 'Reset Demo' })).not.toBeInTheDocument();
    expect(reset).not.toHaveBeenCalled();
  }
});

it('shows progress only after confirmation and follows the backend stages', async () => {
  let progress: (stage: DemoDatasetStage) => void = () => {};
  let finish: (value: null) => void = () => {};
  Object.assign(window.api, {
    getDemoDatasetStatus: vi.fn().mockResolvedValue({ active: 'demo', counts: { incidents: 0, residents: 0, field_officers: 0 } }),
    switchDemoDataset: vi.fn(() => new Promise(resolve => { finish = resolve; })),
    onDemoDatasetProgress: vi.fn(callback => { progress = callback; return () => {}; }),
  });
  render(<DemoDatasetSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Switch to Old records' }));
  expect(screen.queryByRole('progressbar')).toBeNull();
  act(() => progress('backup'));
  expect(screen.getByText('Saving the active dataset')).toBeInTheDocument();
  expect(screen.getByRole('progressbar')).toHaveAttribute('value', '1');
  act(() => progress('verify'));
  expect(screen.getByRole('progressbar')).toHaveAttribute('value', '3');
  await act(async () => finish(null));
  expect(screen.queryByRole('progressbar')).toBeNull();
});
