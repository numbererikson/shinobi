import { errorMessage } from './api';

export type ToastKind = 'ok' | 'err';

export interface ToastMessage {
  id: number;
  kind: ToastKind;
  text: string;
}

export const TOAST_EVENT = 'shinobi:toast';

let nextId = 1;

/** Show a short message in the corner of the screen (rendered by <Toaster />). */
export function showToast(kind: ToastKind, text: string): void {
  const detail: ToastMessage = { id: nextId++, kind, text };
  window.dispatchEvent(new CustomEvent<ToastMessage>(TOAST_EVENT, { detail }));
}

/** "Could not <do something>: <reason>" for a failed action. */
export function toastError(what: string, e: unknown): void {
  showToast('err', `${what}: ${errorMessage(e)}`);
}
