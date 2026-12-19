import { Building2, Headphones, Loader2, RefreshCw, Shield, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';

interface Station { id: number; name: string; agencies: { name: string; short_name: string } | null; accounts: { username: string; role: string; registered: boolean }[] }

export default function LocalRoleSwitcher() {
  const [unlocked, setUnlocked] = useState(false);
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [registrationMessage, setRegistrationMessage] = useState('');
  const [stations, setStations] = useState<Station[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [current, setCurrent] = useState<{ role: string; stationName: string | null } | null>(null);
  const load = async () => {
    setLoading(true); setError('');
    try { setStations(await window.api.listLocalRoleStations()); }
    catch (failure: any) { setError(failure.message || 'Could not load stations.'); }
    finally { setLoading(false); }
  };
  useEffect(() => {
    document.title = 'iReport · Station role switcher';
    window.api.getLocalRoleState().then((state) => { setUnlocked(state.unlocked); if (state.unlocked) void load(); else setLoading(false); }).catch((failure) => { setError(failure.message); setLoading(false); });
  }, []);
  const unlock = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy('unlock'); setError('');
    try { await window.api.unlockLocalRoles(pin); setPin(''); setUnlocked(true); await load(); }
    catch (failure: any) { setError(failure.message); }
    finally { setBusy(''); }
  };
  const register = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy('register'); setError(''); setRegistrationMessage('');
    try { const result = await window.api.registerStationRoleLogins(password); setPassword(''); setRegistrationMessage(`${result.registered} station logins saved securely on this PC.`); await load(); }
    catch (failure: any) { setError(failure.message); }
    finally { setBusy(''); }
  };
  const switchRole = async (role: 'Admin' | 'Chief' | 'Desk Officer', stationId?: number) => {
    const key = `${stationId || 'main'}:${role}`;
    setBusy(key); setError('');
    try { setCurrent(await window.api.switchLocalRole({ role, stationId })); }
    catch (failure: any) { setError((failure.message || 'Could not switch role.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
    finally { setBusy(''); }
  };
  const button = (role: 'Chief' | 'Desk Officer', station: Station) => {
    const key = `${station.id}:${role}`;
    const account = station.accounts.find((account) => account.role === role);
    const selected = current?.role === role && current.stationName === station.name;
    const Icon = role === 'Chief' ? Shield : Headphones;
    return <button type="button" title={!account?.registered ? 'Register the station password on this PC first.' : account.username} disabled={Boolean(busy) || !account?.registered} onClick={() => void switchRole(role, station.id)}
      className={`flex min-h-12 flex-1 items-center justify-center gap-2 rounded-lg border px-3 py-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 ${selected ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300 bg-white text-slate-800 hover:border-blue-400 hover:bg-blue-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700'}`}>
      {busy === key ? <Loader2 size={17} className="animate-spin" /> : <Icon size={17} />} <span>{role}<span className="mt-0.5 block text-xs font-normal opacity-80">{account?.username || 'Not configured'}</span></span>
    </button>;
  };
  if (!unlocked) return <main className="h-screen overflow-y-auto bg-slate-50 p-6 text-slate-900 dark:bg-slate-950 dark:text-white">
    <Shield className="mb-4 h-10 w-10 text-blue-600" /><h1 className="text-2xl font-bold">Unlock testing tools</h1>
    <p className="mt-3 text-sm leading-6 text-slate-500">Enter the testing PIN to open the station account switcher.</p>
    <p className="mt-2 text-xs leading-5 text-slate-500">Toggle this window with Ctrl + Alt + 0, or Ctrl + Shift + 0 if Windows allows it.</p>
    <form onSubmit={unlock} className="mt-6 space-y-3"><label className="block text-sm font-medium">Testing PIN<input aria-label="Testing PIN" type="password" inputMode="numeric" autoComplete="off" autoFocus value={pin} onChange={event => setPin(event.target.value)} className="mt-2 block min-h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-950 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white" /></label>
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    <button disabled={Boolean(busy) || !pin} className="min-h-12 w-full rounded-lg bg-blue-600 px-4 font-semibold text-white disabled:opacity-50">{busy ? 'Unlocking…' : 'Unlock switcher'}</button></form>
  </main>;
  return <main className="h-screen overflow-y-auto bg-slate-50 p-5 text-slate-900 dark:bg-slate-950 dark:text-white">
    <header className="mb-5">
      <span className="rounded-md bg-blue-100 px-2 py-1 text-xs font-semibold text-blue-800 dark:bg-blue-950 dark:text-blue-200">Group testing tools</span>
      <h1 className="mt-3 text-2xl font-bold">Switch station &amp; role</h1>
      <p className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-400">Click a station account to sign in. Saved logins make switching a single click.</p>
      <p className="mt-2 text-xs leading-5 text-slate-500 dark:text-slate-400">Uses the real station accounts in Supabase. Actions are recorded under the selected station account.</p>
    </header>
    {error && <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">{error}</p>}
    {current && <p role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">Now using <strong>{current.role}</strong>{current.stationName ? ` · ${current.stationName}` : ''}</p>}
    <details className="mb-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900" open={!loading && stations.some(station => station.accounts.some(account => !account.registered))}>
      <summary className="cursor-pointer text-sm font-semibold">Register accounts on this PC</summary>
      <p className="mt-2 text-xs leading-5 text-slate-500 dark:text-slate-400">Enter the shared station password once. The six logins are verified with Supabase and saved using Windows encryption.</p>
      <form onSubmit={register} className="mt-3 space-y-2"><input aria-label="Station account password" type="password" autoComplete="off" placeholder="Station account password" value={password} onChange={event => setPassword(event.target.value)} className="block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-950 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
      <button disabled={Boolean(busy) || !password} className="min-h-11 w-full rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white disabled:opacity-50">{busy === 'register' ? 'Verifying logins…' : 'Save station logins'}</button></form>
      {registrationMessage && <p role="status" className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">{registrationMessage}</p>}
    </details>
    <div className="mb-4 flex gap-2">
      <button type="button" disabled={Boolean(busy)} onClick={() => void switchRole('Admin')} className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900"><UserRound size={17} />{busy === 'main:Admin' ? 'Switching…' : 'Main Admin'}</button>
      <button type="button" disabled={Boolean(busy) || loading} onClick={() => void load()} aria-label="Refresh stations" className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 bg-white hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800"><RefreshCw size={17} className={loading ? 'animate-spin' : ''} /></button>
    </div>
    <div className="space-y-3">
      {loading ? <p role="status" className="py-8 text-center text-sm text-slate-500">Loading stations…</p> : stations.map(station => <section key={station.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="mb-4 flex items-start gap-3"><Building2 size={21} className="mt-1 shrink-0 text-blue-600 dark:text-blue-400" /><div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{station.agencies?.short_name || 'Agency'} · Station {station.id}</p><h2 className="mt-1 text-base font-semibold">{station.name}</h2></div></div>
        <div className="flex gap-2">{button('Desk Officer', station)}{button('Chief', station)}</div>
      </section>)}
      {!loading && !stations.length && <p className="py-8 text-center text-sm text-slate-500">No stations found. Add a station in the Admin app, then refresh.</p>}
    </div>
  </main>;
}
