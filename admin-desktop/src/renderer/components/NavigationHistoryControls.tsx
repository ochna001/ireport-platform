import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';

export default function NavigationHistoryControls() {
  const location = useLocation();
  const navigate = useNavigate();
  const action = useNavigationType();
  const index = Number(window.history.state?.idx ?? 0);
  const first = useRef(index);
  const [last, setLast] = useState(index);
  useEffect(() => {
    if (action === 'PUSH') setLast(index);
    else if (action === 'REPLACE') setLast(previous => Math.max(previous, index));
  }, [location.key, action, index]);
  const canBack = index > first.current;
  const canForward = index < last;
  const buttonClass = 'inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg text-slate-700 transition-colors enabled:hover:bg-slate-100 enabled:hover:text-slate-950 disabled:cursor-not-allowed disabled:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-slate-200 dark:enabled:hover:bg-slate-800 dark:enabled:hover:text-white dark:disabled:text-slate-500 dark:focus-visible:ring-blue-300';
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        if (event.key === 'ArrowLeft' && canBack) navigate(-1);
        if (event.key === 'ArrowRight' && canForward) navigate(1);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [canBack, canForward, navigate]);
  return <div className="mr-3 flex shrink-0 items-center gap-1 border-r border-border-token pr-3" role="group" aria-label="Navigation history">
    <button type="button" onClick={() => navigate(-1)} disabled={!canBack} title="Back (Alt+Left)" aria-label="Go back" className={buttonClass}><ArrowLeft size={17} /></button>
    <button type="button" onClick={() => navigate(1)} disabled={!canForward} title="Forward (Alt+Right)" aria-label="Go forward" className={buttonClass}><ArrowRight size={17} /></button>
  </div>;
}
