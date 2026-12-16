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

  getSetting: (key: string) => invoke<string | null>('get_setting', { key }),
  setSetting: (key: string, value: string) => invoke<void>('set_setting', { key, value }),
};
