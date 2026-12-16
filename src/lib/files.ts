import { invoke } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';

/**
 * Asks where to save and writes the file. Returns false if the user cancelled.
 * Strings are written as UTF-8.
 */
export async function saveFile(defaultName: string, data: Uint8Array | string, filter: { name: string; ext: string }) {
  const path = await save({ defaultPath: defaultName, filters: [{ name: filter.name, extensions: [filter.ext] }] });
  if (!path) return false;
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  await invoke('save_export', { path, data: Array.from(bytes) });
  return true;
}

/** File name from a form name: lower case, umlauts spelled out, only a-z 0-9 _ - */
export function fileBase(name: string, diameter: number, height: number): string {
  const base = name
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${base || 'form'}_${Math.round(diameter)}x${Math.round(height)}`;
}
