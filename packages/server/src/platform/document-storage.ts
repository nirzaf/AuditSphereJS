import { removeObject, storageProvider, storeFile } from './storage.js';

export const DOCUMENT_STORAGE = Symbol('DOCUMENT_STORAGE');
/** The part of the evidence store a service may be handed; a test supplies its own. */
export type DocumentStorage = { provider: typeof storageProvider; storeFile: typeof storeFile; removeObject: typeof removeObject };
export const documentStorage: DocumentStorage = { provider: storageProvider, storeFile, removeObject };
