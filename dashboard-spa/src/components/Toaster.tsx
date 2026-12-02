import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { TOAST_EVENT, type ToastMessage } from '../lib/toast';

const OK_MS = 4000;
const ERROR_MS = 8000;
const MAX_VISIBLE = 3;

/** Renders the messages sent with showToast(): newest at the bottom, each closes by itself. */
export function Toaster() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const onToast = (e: Event): void => {
      const toast = (e as CustomEvent<ToastMessage>).detail;
      setToasts((cur) => [...cur, toast].slice(-MAX_VISIBLE));
      const timer = setTimeout(
        () => {
          timers.delete(timer);
          setToasts((cur) => cur.filter((t) => t.id !== toast.id));
        },
        toast.kind === 'ok' ? OK_MS : ERROR_MS,
      );
      timers.add(timer);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      timers.forEach((t) => clearTimeout(t));
    };
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div className="fixed z-[110] bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 left-4 sm:left-auto flex flex-col items-end gap-2 pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.kind === 'err' ? 'alert' : 'status'}
          className={clsx(
            'pointer-events-auto max-w-full sm:max-w-md px-3 py-2 rounded text-sm flex items-start gap-2 border shadow-lg bg-panel',
            t.kind === 'ok' ? 'border-success text-success' : 'border-danger text-danger',
          )}
        >
          {t.kind === 'ok' ? <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0" /> : <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />}
          <span className="min-w-0 break-words">{t.text}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setToasts((cur) => cur.filter((x) => x.id !== t.id))}
            className="flex-shrink-0 opacity-70 hover:opacity-100"
          >
            <X className="w-3.5 h-3.5 mt-0.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
