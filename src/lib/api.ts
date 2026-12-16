// Typed wrappers around the Rust commands (src-tauri/src/lib.rs).
import { invoke } from '@tauri-apps/api/core';

export type FormStatus = 'draft' | 'testing' | 'production';

export interface Collection {
  id: number;
  name: string;
  formCount: number;
  createdAt: string;
  updatedAt: string;
}

/** As stored: profile, rib and glaze are JSON documents of the geometry core. */
export interface StoredForm {
  id: number;
  name: string;
  status: FormStatus;
  profile: string;
  rib: string;
  glaze: string;
  notes: string;
  collectionIds: number[];
  createdAt: string;
  updatedAt: string;
}

export type FormPatch = Partial<Pick<StoredForm, 'name' | 'status' | 'profile' | 'rib' | 'glaze' | 'notes'>>;

export type AssignMode = 'move' | 'copy' | 'link';

export interface Slicer {
  id: string;
  name: string;
}

export const api = {
  listCollections: () => invoke<Collection[]>('list_collections'),
  createCollection: (name: string) => invoke<number>('create_collection', { name }),
  renameCollection: (id: number, name: string) => invoke<void>('rename_collection', { id, name }),
  deleteCollection: (id: number) => invoke<void>('delete_collection', { id }),
  reorderCollection: (collectionId: number, formIds: number[]) =>
    invoke<void>('reorder_collection', { collectionId, formIds }),

  listForms: (collectionId: number | null = null) => invoke<StoredForm[]>('list_forms', { collectionId }),
  getForm: (id: number) => invoke<StoredForm>('get_form', { id }),
  createForm: (data: FormPatch, collectionIds: number[]) => invoke<number>('create_form', { data, collectionIds }),
  updateForm: (id: number, data: FormPatch) => invoke<void>('update_form', { id, data }),
  duplicateForm: (id: number, name: string) => invoke<number>('duplicate_form', { id, name }),
  deleteForm: (id: number) => invoke<void>('delete_form', { id }),
  setFormCollections: (id: number, collectionIds: number[]) =>
    invoke<void>('set_form_collections', { id, collectionIds }),

  /** link: also in the target; move: and out of `from`; copy: independent copies. Returns the ids in the target. */
  assignForms: (formIds: number[], target: number, mode: AssignMode, from: number | null) =>
    invoke<number[]>('assign_forms', { formIds, target, mode, from }),
  deleteForms: (ids: number[]) => invoke<void>('delete_forms', { ids }),

  backupTo: (path: string) => invoke<void>('backup_to', { path }),
  /** Returns the file the previous data was saved to. */
  restoreFrom: (path: string) => invoke<string>('restore_from', { path }),
  backupFolder: () => invoke<string>('backup_folder'),

  installedSlicers: () => invoke<Slicer[]>('installed_slicers'),
  openInSlicer: (slicer: string, fileName: string, data: Uint8Array) =>
    invoke<void>('open_in_slicer', { slicer, fileName, data: Array.from(data) }),

  getSetting: (key: string) => invoke<string | null>('get_setting', { key }),
  setSetting: (key: string, value: string) => invoke<void>('set_setting', { key, value }),
};
