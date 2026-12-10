import { useSyncExternalStore } from 'react';
import type { Session } from '@/lib/ccAgent.types';

type CompleteInboxTask = (session: Session, onConfirmationNeeded: () => void) => Promise<unknown>;
let completeTask: CompleteInboxTask | null = null;
const listeners = new Set<() => void>();
const snapshot = () => completeTask;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Expose the ordinary inbox completion flow to the partner view in this window. */
export function registerInboxCompletion(handler: CompleteInboxTask) {
  completeTask = handler;
  listeners.forEach(listener => listener());
  return () => {
    if (completeTask !== handler) return;
    completeTask = null;
    listeners.forEach(listener => listener());
  };
}

export function useInboxCompletion(): CompleteInboxTask | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
