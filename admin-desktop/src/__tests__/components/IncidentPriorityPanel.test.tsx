import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import IncidentPriorityPanel from '../../renderer/components/IncidentPriorityPanel';

const initial = { revision: 4, selection: 'use_ai', effective_priority: 'undetermined', ai_priority: 'undetermined', source: 'ai', reason: null, actor_name: null, updated_at: null };
const getPriority = vi.fn();
const setPriority = vi.fn();
beforeEach(() => {
  getPriority.mockReset().mockResolvedValue(initial);
  setPriority.mockReset().mockResolvedValue({ ...initial, revision: 5, selection: 'immediate_review', effective_priority: 'immediate_review', source: 'staff', reason: 'Resident reports a person trapped', actor_name: 'Desk Officer' });
  Object.assign(window.api, { getIncidentPriority: getPriority, setIncidentPriority: setPriority });
});
afterEach(cleanup);

it('requires a reason and saves the staff decision against the reviewed revision', async () => {
  const changed = vi.fn();
  render(<IncidentPriorityPanel incidentId="incident" actorId="desk" disabled={false} onChanged={changed} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Set priority' })).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: 'Set priority' }));
  fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'urgent_review' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alert Chief' }));
  expect(screen.getByRole('button', { name: 'Save priority' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Reason for this decision'), { target: { value: 'Resident reports a person trapped' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save priority' }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(setPriority).toHaveBeenCalledWith({ incidentId: 'incident', actorId: 'desk', expectedRevision: 4, priority: 'immediate_review', reason: 'Resident reports a person trapped' });
  expect(screen.getByText(/Staff decision by Desk Officer/)).toBeVisible();
});

it('disables priority changes for finished incidents', async () => {
  render(<IncidentPriorityPanel incidentId="incident" actorId="chief" disabled onChanged={vi.fn()} />);
  expect(await screen.findByText('No priority recorded')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Set priority' })).not.toBeInTheDocument();
  expect(setPriority).not.toHaveBeenCalled();
});
