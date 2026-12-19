import { RefreshCw, RotateCcw, Trash2, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Modal } from './ui';

interface Account {
  id: string; display_name?: string; email: string; role: string; status?: string;
  agency_stations?: { name: string } | null;
}
interface ResetSnapshot { id: string; created_at: string; count: number; releases_assignments?: boolean; assignments?: number }
type Action = { type: 'reset' | 'release' | 'revert' } | { type: 'delete'; account: Account };
const OFFICER_ROLES = ['Chief', 'Desk Officer', 'Field Officer'];

export default function AccountMaintenanceSettings() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [snapshot, setSnapshot] = useState<ResetSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [action, setAction] = useState<Action | null>(null);
  const [confirmation, setConfirmation] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const [users, reset] = await Promise.all([window.api.getUsers(), window.api.getOfficerAvailabilityReset()]);
      setAccounts(users.filter((user: Account) => user.email !== 'pin-admin@system.ireport.local'));
      setSnapshot(reset);
      setError('');
    } catch (err: any) {
      setError(err.message || 'Could not load account maintenance.');
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const confirmAction = async () => {
    if (!action) return;
    setBusy(true); setError(''); setMessage('');
    try {
      if (action.type === 'reset') {
        const result = await window.api.resetOfficerAvailability();
        if (typeof result?.count !== 'number') throw new Error('Availability reset was not confirmed. Reload before retrying.');
        setSnapshot(result.id ? result as ResetSnapshot : null);
        setMessage(result.count ? `${result.count} officer statuses set to available. Existing incident teams remain assigned; those officers cannot be dispatched elsewhere until released. You can revert this reset below.` : 'All active officer accounts already have an available status. Existing incident assignments still apply.');
      } else if (action.type === 'release') {
        const result = await window.api.resetOfficerAssignments();
        if (!result?.id || !result.releases_assignments) throw new Error('Assignment reset was not confirmed. Reload before retrying.');
        setSnapshot(result);
        setMessage(`${result.count} officers made available and removed from ${result.assignments} active incident teams. Stations, resources and report history were preserved.`);
      } else if (action.type === 'revert') {
        if (!snapshot) throw new Error('Reload to find the reset to revert.');
        const result = await window.api.revertOfficerAvailability(snapshot.id);
        if (typeof result?.restored !== 'number') throw new Error('Revert was not confirmed. Reload before retrying.');
        setSnapshot(null);
        setMessage(result.already_reverted ? 'This reset was already reverted.' :
          `${result.restored} previous statuses restored.${result.skipped ? ` ${result.skipped} officers were skipped because their status changed or their account was removed.` : ''}`);
      } else {
        const result = await window.api.deleteUser(action.account.id);
        if (!result?.success) throw new Error('Account deletion was not confirmed.');
        setMessage(`${action.account.display_name || action.account.email} was permanently deleted.`);
        setAccounts(current => current.filter(user => user.id !== action.account.id));
      }
      setAction(null); setConfirmation('');
      await load();
    } catch (err: any) { setError(err.message || 'Account maintenance failed.'); }
    finally { setBusy(false); }
  };
  const openAction = (next: Action) => { setAction(next); setConfirmation(''); setError(''); setMessage(''); };
  const visible = accounts.filter(user =>
    (filter === 'all' || (filter === 'officers' ? OFFICER_ROLES.includes(user.role) : user.role === 'Resident')) &&
    `${user.display_name || ''} ${user.email} ${user.agency_stations?.name || ''}`.toLowerCase().includes(search.toLowerCase()));
  const button = 'rounded-lg border border-slate-300 dark:border-slate-600 px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-blue-500';

  return (
    <section className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-100 dark:border-slate-700 overflow-hidden">
      <div className="p-4 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 flex items-center gap-3">
        <Users className="w-5 h-5 text-blue-600" />
        <h2 className="font-semibold text-slate-800 dark:text-white">Officers and accounts</h2>
      </div>
      <div className="p-4 space-y-4">
        {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        {message && <p role="status" className="text-sm text-green-700 dark:text-green-400">{message}</p>}
        <div>
          <h3 className="font-medium text-slate-800 dark:text-white">Officer availability</h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Reset status labels only, or also release officers from active incident teams so they can be dispatched again. Disabled accounts are excluded. Station and resource assignments stay in place.</p>
          <div className="flex flex-wrap gap-2 mt-3">
            <button className={button} disabled={loading || busy || !!snapshot || !!error} onClick={() => openAction({ type: 'reset' })}>Reset officer statuses to available</button>
            <button className={button} disabled={loading || busy || !!snapshot?.releases_assignments || !!error} onClick={() => openAction({ type: 'release' })}>Make available and release assignments</button>
            <button className={button} disabled={loading || busy || !snapshot} onClick={() => openAction({ type: 'revert' })}><RotateCcw className="inline w-4 h-4 mr-1" />Revert last reset</button>
            <button aria-label="Refresh accounts and reset information" className={button} disabled={loading || busy} onClick={() => void load()}><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /></button>
          </div>
          {snapshot && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Last reset: {new Date(snapshot.created_at).toLocaleString()} · {snapshot.count} officers. {snapshot.releases_assignments ? 'Officer assignments were released. Revert restores teams and statuses together if none changed afterwards.' : 'Revert restores only statuses that have not changed since that reset.'} Revert before starting another reset.</p>}
        </div>
        <div className="border-t border-slate-100 dark:border-slate-700 pt-4">
          <h3 className="font-medium text-slate-800 dark:text-white">Delete users and officers</h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Permanently remove an account and its login. Accounts with incident assignments or report history cannot be deleted.</p>
          <div className="flex gap-2 mt-3">
            <input aria-label="Search accounts" placeholder="Search name, email or station" value={search} onChange={event => setSearch(event.target.value)} className="min-w-0 flex-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 p-2 text-sm dark:text-white" />
            <select aria-label="Account type" value={filter} onChange={event => setFilter(event.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 p-2 text-sm dark:text-white"><option value="all">All accounts</option><option value="officers">Officers</option><option value="users">Residents</option></select>
          </div>
          <ul className="mt-3 max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-700">
            {visible.map(user => <li key={user.id} className="flex justify-between items-center gap-3 py-3">
              <div className="min-w-0"><p className="font-medium text-sm text-slate-800 dark:text-white break-words">{user.display_name || user.email}</p><p className="text-xs text-slate-500 dark:text-slate-400 break-words">{user.email} · {user.role}{user.agency_stations?.name ? ` · ${user.agency_stations.name}` : ''}{OFFICER_ROLES.includes(user.role) ? ` · ${user.status || 'No status'}` : ''}</p></div>
              <button disabled={loading || busy} className="shrink-0 rounded-lg border border-red-200 dark:border-red-900 p-2 text-red-600 disabled:opacity-50" aria-label={`Permanently delete ${user.display_name || user.email}`} onClick={() => openAction({ type: 'delete', account: user })}><Trash2 className="w-4 h-4" /></button>
            </li>)}
          </ul>
          {!loading && visible.length === 0 && <p className="text-sm text-slate-500 mt-3">No matching accounts.</p>}
        </div>
      </div>
      <Modal isOpen={!!action} busy={busy} onClose={() => setAction(null)} title={action?.type === 'delete' ? 'Permanently delete account' : action?.type === 'release' ? 'Release officer assignments' : action?.type === 'revert' ? 'Revert officer availability' : 'Reset officer availability'}
        footer={<><button className={button} disabled={busy} onClick={() => setAction(null)}>Cancel</button><button className={`${button} ${action?.type === 'delete' ? 'text-red-600' : ''}`} disabled={busy || (action?.type === 'delete' && confirmation !== 'DELETE')} onClick={() => void confirmAction()}>{busy ? 'Working…' : action?.type === 'delete' ? 'Permanently delete' : action?.type === 'revert' ? 'Revert reset' : 'Make all available'}</button></>}>
        {action?.type === 'delete' ? <>
          <p className="text-sm text-slate-700 dark:text-slate-300">Delete <strong>{action.account.display_name || action.account.email}</strong> ({action.account.email})? This permanently removes the account and cannot be reverted.</p>
          <label className="block mt-4 text-sm dark:text-slate-300">Type DELETE to confirm<input value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="off" className="block mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 p-2 dark:text-white" /></label>
        </> : <p className="text-sm text-slate-700 dark:text-slate-300">{action?.type === 'release' ? 'Make all active officers available and remove them from active primary and supporting incident teams? Station and resource assignments remain. Current reports and history are kept. Revert can restore the teams only before any later assignment or progress changes.' : action?.type === 'revert' ? snapshot?.releases_assignments ? 'Restore the saved officer teams and statuses together. This is blocked if officers or incidents changed after the reset.' : 'Restore the statuses saved before the last reset. Officers whose statuses changed afterwards will be skipped.' : 'Set all active Chief, Desk Officer and Field Officer accounts to available? Their previous statuses will be saved for the revert button.'}</p>}
        {error && <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
      </Modal>
    </section>
  );
}
