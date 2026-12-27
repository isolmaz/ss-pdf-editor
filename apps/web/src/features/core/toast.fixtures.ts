import { toastStore } from './toast-store';

/** The text of the message on screen, `null` when there is none. */
export const toastText = (): string | null => toastStore.get().toast?.text ?? null;
