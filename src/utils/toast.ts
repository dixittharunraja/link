// A small app-wide notice queue. Anything (a hook, a callback that only had addLog before) can call
// toast.error(...) so a failure the user should know about reaches the screen, not just the log.
// Each notice dismisses itself with a one-shot timer; nothing runs while the queue is empty.

export type ToastKind = 'info' | 'success' | 'error';

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

const DURATION: Record<ToastKind, number> = { info: 4000, success: 4000, error: 7000 };
const MAX_VISIBLE = 3;

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function emit() {
  for (const l of listeners) l();
}

export function dismissToast(id: number): void {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
  const before = items.length;
  items = items.filter((i) => i.id !== id);
  if (items.length !== before) emit();
}

function show(kind: ToastKind, message: string): number {
  // The same message twice in a row (a retry loop failing) is shown once, with its timer restarted.
  const same = items.find((i) => i.message === message && i.kind === kind);
  if (same) dismissToast(same.id);
  const id = nextId++;
  items = [...items, { id, kind, message }].slice(-MAX_VISIBLE);
  timers.set(id, setTimeout(() => dismissToast(id), DURATION[kind]));
  emit();
  return id;
}

export const toast = {
  info: (message: string) => show('info', message),
  success: (message: string) => show('success', message),
  error: (message: string) => show('error', message),
};

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getToasts(): ToastItem[] {
  return items;
}
