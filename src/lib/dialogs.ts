// Native dialogs (window.confirm does not show a dialog in the app's web view).
import { ask } from '@tauri-apps/plugin-dialog';
import { get } from 'svelte/store';
import { t } from '$lib/i18n';

/** Asks before something that cannot be undone. The default button is Cancel's opposite: name the action. */
export function confirmDestructive(message: string, action: string): Promise<boolean> {
  const tr = get(t);
  return ask(message, { title: 'PotteryRibs', kind: 'warning', okLabel: action, cancelLabel: tr('common.cancel') });
}
