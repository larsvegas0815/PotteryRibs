// Typed wrappers around the Rust commands (src-tauri/src/lib.rs).
import { invoke } from '@tauri-apps/api/core';

export type FormStatus = 'draft' | 'testing' | 'production';
export const STATUSES: FormStatus[] = ['draft', 'testing', 'production'];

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

/** A database file in the list of open ones. */
export interface Database {
  id: number;
  path: string;
  name: string;
  /** false: not open (not reachable, e.g. the NAS is not connected, or still connecting) */
  available: boolean;
  /** being opened right now (in the background) */
  connecting: boolean;
}

export type TransferMode = 'move' | 'copy';

export const api = {
  listDatabases: () => invoke<Database[]>('list_databases'),
  /** Opens an existing file, or with `create` makes a new, empty database there. */
  openDatabase: (path: string, create = false) => invoke<number>('open_database', { path, create }),
  closeDatabase: (id: number) => invoke<void>('close_database', { id }),
  /** Tries again, in the background, to open a database that was not reachable (event: databases-changed). */
  reconnectDatabase: (id: number) => invoke<void>('reconnect_database', { id }),

  listCollections: (db: number) => invoke<Collection[]>('list_collections', { db }),
  createCollection: (db: number, name: string) => invoke<number>('create_collection', { db, name }),
  renameCollection: (db: number, id: number, name: string) => invoke<void>('rename_collection', { db, id, name }),
  deleteCollection: (db: number, id: number) => invoke<void>('delete_collection', { db, id }),
  reorderCollection: (db: number, collectionId: number, formIds: number[]) =>
    invoke<void>('reorder_collection', { db, collectionId, formIds }),

  listForms: (db: number, collectionId: number | null = null) =>
    invoke<StoredForm[]>('list_forms', { db, collectionId }),
  getForm: (db: number, id: number) => invoke<StoredForm>('get_form', { db, id }),
  createForm: (db: number, data: FormPatch, collectionIds: number[]) =>
    invoke<number>('create_form', { db, data, collectionIds }),
  updateForm: (db: number, id: number, data: FormPatch) => invoke<void>('update_form', { db, id, data }),
  duplicateForm: (db: number, id: number, name: string) => invoke<number>('duplicate_form', { db, id, name }),
  deleteForm: (db: number, id: number) => invoke<void>('delete_form', { db, id }),
  setFormCollections: (db: number, id: number, collectionIds: number[]) =>
    invoke<void>('set_form_collections', { db, id, collectionIds }),

  /** link: also in the target; move: and out of `from`; copy: independent copies. Returns the ids in the target. */
  assignForms: (db: number, formIds: number[], target: number, mode: AssignMode, from: number | null) =>
    invoke<number[]>('assign_forms', { db, formIds, target, mode, from }),
  deleteForms: (db: number, ids: number[]) => invoke<void>('delete_forms', { db, ids }),

  /** A collection with its forms into another database; move deletes it in the source. */
  transferCollection: (from: number, collectionId: number, to: number, mode: TransferMode) =>
    invoke<number>('transfer_collection', { from, collectionId, to, mode }),
  /** Forms into a collection of another database; move takes them out of the source collection. */
  transferForms: (
    from: number,
    formIds: number[],
    sourceCollection: number | null,
    to: number,
    target: number,
    mode: TransferMode,
  ) => invoke<number[]>('transfer_forms', { from, formIds, sourceCollection, to, target, mode }),

  backupTo: (db: number, path: string) => invoke<void>('backup_to', { db, path }),
  /** Returns the file the previous data was saved to. */
  restoreFrom: (db: number, path: string) => invoke<string>('restore_from', { db, path }),
  backupFolder: (db: number) => invoke<string>('backup_folder', { db }),

  installedSlicers: () => invoke<Slicer[]>('installed_slicers'),
  openInSlicer: (slicer: string, fileName: string, data: Uint8Array) =>
    invoke<void>('open_in_slicer', { slicer, fileName, data: Array.from(data) }),

  getSetting: (key: string) => invoke<string | null>('get_setting', { key }),
  setSetting: (key: string, value: string) => invoke<void>('set_setting', { key, value }),
};
