import {
  InheritanceCertificate,
  KhatianRecord,
  ProxyConfig,
  QueueTask,
  SmartPauseConfig,
  SmartSchedulerConfig,
  VerifiedBlobRecord,
} from '../types/land';
import { detectDefaultTransportMode } from './eporchaTechClient';

const DB_NAME = 'LandArchiveBD_v2';
const DB_VERSION = 3;
const BLOB_STORE = 'lr_eporcha_blobs_v2';
const ALIAS_BLOB_STORE = 'lr_verified_blobs';
const RECORD_STORE = 'lr_eporcha_records_v2';
const INHERITANCE_CERT_STORE = 'lr_inheritance_certificates_v1';

const QUEUE_STORAGE_KEY = 'lr_eporcha_queue_v2';
const PROXY_CONFIG_KEY = 'lr_eporcha_proxy_config_v2';
const SCHEDULER_CONFIG_KEY = 'lr_eporcha_scheduler_config_v1';
const SMART_PAUSE_CONFIG_KEY = 'lr_eporcha_smart_pause_config_v1';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this environment'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        db.createObjectStore(BLOB_STORE, { keyPath: 'taskId' });
      }
      if (!db.objectStoreNames.contains(ALIAS_BLOB_STORE)) {
        db.createObjectStore(ALIAS_BLOB_STORE, { keyPath: 'taskId' });
      }
      if (!db.objectStoreNames.contains(RECORD_STORE)) {
        db.createObjectStore(RECORD_STORE, { keyPath: 'recordId' });
      }
      if (!db.objectStoreNames.contains(INHERITANCE_CERT_STORE)) {
        db.createObjectStore(INHERITANCE_CERT_STORE, {
          keyPath: 'certificateId',
        });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveVerifiedPdfBlob(record: VerifiedBlobRecord): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const storeNames = [BLOB_STORE];
    if (db.objectStoreNames.contains(ALIAS_BLOB_STORE)) {
      storeNames.push(ALIAS_BLOB_STORE);
    }
    const tx = db.transaction(storeNames, 'readwrite');
    tx.objectStore(BLOB_STORE).put(record);
    if (db.objectStoreNames.contains(ALIAS_BLOB_STORE)) {
      tx.objectStore(ALIAS_BLOB_STORE).put(record);
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function batchUpdateVerifiedBlobFileNames(
  renameMap: Map<string, string>
): Promise<{ updatedCount: number }> {
  if (renameMap.size === 0) return { updatedCount: 0 };
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const storeNames = [BLOB_STORE];
    if (db.objectStoreNames.contains(ALIAS_BLOB_STORE)) {
      storeNames.push(ALIAS_BLOB_STORE);
    }
    const tx = db.transaction(storeNames, 'readwrite');
    const primaryStore = tx.objectStore(BLOB_STORE);
    const aliasStore = db.objectStoreNames.contains(ALIAS_BLOB_STORE)
      ? tx.objectStore(ALIAS_BLOB_STORE)
      : null;

    let updatedCount = 0;
    const req = primaryStore.openCursor();

    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const record = cursor.value as VerifiedBlobRecord;
        if (renameMap.has(record.taskId)) {
          const newName = renameMap.get(record.taskId)!;
          if (newName && newName !== record.fileName) {
            record.fileName = newName;
            cursor.update(record);
            if (aliasStore) {
              aliasStore.put(record);
            }
            updatedCount++;
          }
        }
        cursor.continue();
      }
    };

    tx.oncomplete = () => {
      db.close();
      resolve({ updatedCount });
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function getVerifiedPdfBlob(
  taskId: string
): Promise<VerifiedBlobRecord | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BLOB_STORE, 'readonly');
    const req = tx.objectStore(BLOB_STORE).get(taskId);
    req.onsuccess = () => {
      db.close();
      resolve(req.result as VerifiedBlobRecord | undefined);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function getAllVerifiedPdfBlobs(): Promise<VerifiedBlobRecord[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BLOB_STORE, 'readonly');
    const req = tx.objectStore(BLOB_STORE).getAll();
    req.onsuccess = () => {
      db.close();
      resolve((req.result as VerifiedBlobRecord[]) || []);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function getAllVerifiedBlobTaskIds(): Promise<string[]> {
  try {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readonly');
      const req = tx.objectStore(BLOB_STORE).getAllKeys();
      req.onsuccess = () => {
        db.close();
        resolve(((req.result as IDBValidKey[]) || []).map((k) => String(k)));
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return [];
  }
}

export async function clearAllVerifiedPdfBlobs(): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const storeNames = [BLOB_STORE];
    if (db.objectStoreNames.contains(ALIAS_BLOB_STORE)) {
      storeNames.push(ALIAS_BLOB_STORE);
    }
    const tx = db.transaction(storeNames, 'readwrite');
    tx.objectStore(BLOB_STORE).clear();
    if (db.objectStoreNames.contains(ALIAS_BLOB_STORE)) {
      tx.objectStore(ALIAS_BLOB_STORE).clear();
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function saveExtractedKhatianRecords(records: KhatianRecord[]): Promise<void> {
  if (records.length === 0) return;
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(RECORD_STORE, 'readwrite');
    const store = tx.objectStore(RECORD_STORE);
    for (const rec of records) {
      store.put(rec);
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function getAllExtractedKhatianRecords(): Promise<KhatianRecord[]> {
  try {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(RECORD_STORE, 'readonly');
      const req = tx.objectStore(RECORD_STORE).getAll();
      req.onsuccess = () => {
        db.close();
        resolve((req.result as KhatianRecord[]) || []);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return [];
  }
}

export async function clearExtractedKhatianRecords(): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(RECORD_STORE, 'readwrite');
    tx.objectStore(RECORD_STORE).clear();
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function saveInheritanceCertificate(
  cert: InheritanceCertificate
): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(INHERITANCE_CERT_STORE, 'readwrite');
    tx.objectStore(INHERITANCE_CERT_STORE).put(cert);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function saveInheritanceCertificatesBulk(
  certs: InheritanceCertificate[]
): Promise<void> {
  if (certs.length === 0) return;
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(INHERITANCE_CERT_STORE, 'readwrite');
    const store = tx.objectStore(INHERITANCE_CERT_STORE);
    for (const cert of certs) {
      store.put(cert);
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function getAllInheritanceCertificates(): Promise<
  InheritanceCertificate[]
> {
  try {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(INHERITANCE_CERT_STORE, 'readonly');
      const req = tx.objectStore(INHERITANCE_CERT_STORE).getAll();
      req.onsuccess = () => {
        db.close();
        const items = (req.result as InheritanceCertificate[]) || [];
        items.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
        resolve(items);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return [];
  }
}

export async function deleteInheritanceCertificate(
  certificateId: string
): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(INHERITANCE_CERT_STORE, 'readwrite');
    tx.objectStore(INHERITANCE_CERT_STORE).delete(certificateId);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function deleteInheritanceCertificatesBulk(
  certificateIds: string[]
): Promise<void> {
  if (certificateIds.length === 0) return;
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(INHERITANCE_CERT_STORE, 'readwrite');
    const store = tx.objectStore(INHERITANCE_CERT_STORE);
    for (const id of certificateIds) {
      store.delete(id);
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function clearAllInheritanceCertificates(): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(INHERITANCE_CERT_STORE, 'readwrite');
    tx.objectStore(INHERITANCE_CERT_STORE).clear();
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export function loadPersistedQueue(): QueueTask[] {
  try {
    const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function savePersistedQueue(tasks: QueueTask[]): void {
  try {
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(tasks));
  } catch {
    // Ignore storage quota warnings on large lists
  }
}

export function loadProxyConfig(): ProxyConfig {
  const defaultConfig: ProxyConfig = {
    preferredMode: detectDefaultTransportMode(),
    termuxProxyUrl: 'http://127.0.0.1:8787/proxy?url=',
    customCloudflareProxyUrl: '',
    concurrency: 3,
    minDelayMs: 120,
    maxDelayMs: 250,
    autoTuneConcurrency: true,
  };
  try {
    const raw = localStorage.getItem(PROXY_CONFIG_KEY);
    if (!raw) return defaultConfig;
    const parsed = JSON.parse(raw);
    const merged: ProxyConfig = {
      ...defaultConfig,
      ...parsed,
    };
    // Normalize deprecated transport modes from older saved preferences
    if ((merged.preferredMode as string) === 'SCRAPFLY') {
      merged.preferredMode = detectDefaultTransportMode();
    }
    // Auto-upgrade legacy slow 600-1200ms sequential config to fast 120-250ms batch config
    if (merged.minDelayMs >= 600 && merged.maxDelayMs >= 1200) {
      merged.minDelayMs = 120;
      merged.maxDelayMs = 250;
      if (merged.concurrency === 1) {
        merged.concurrency = 3;
      }
    }
    return merged;
  } catch {
    return defaultConfig;
  }
}

export function saveProxyConfig(config: ProxyConfig): void {
  try {
    localStorage.setItem(PROXY_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore
  }
}

export function loadSchedulerConfig(): SmartSchedulerConfig {
  const defaultScheduler: SmartSchedulerConfig = {
    enabled: false,
    startTime: '02:00',
    endTime: '06:00',
    timezoneMode: 'BD_STANDARD',
    autoPauseOutsideWindow: true,
    autoRetryFailedOnWindowStart: true,
  };
  try {
    const raw = localStorage.getItem(SCHEDULER_CONFIG_KEY);
    if (!raw) return defaultScheduler;
    const parsed = JSON.parse(raw);
    return {
      ...defaultScheduler,
      ...parsed,
    };
  } catch {
    return defaultScheduler;
  }
}

export function saveSchedulerConfig(config: SmartSchedulerConfig): void {
  try {
    localStorage.setItem(SCHEDULER_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore
  }
}

export function loadSmartPauseConfig(): SmartPauseConfig {
  const defaultSmartPause: SmartPauseConfig = {
    enabled: true,
    actionMode: 'AUTO_SUSPEND_AND_NOTIFY',
    consecutiveTimeoutsThreshold: 3,
    sustainedLatencyThresholdMs: 3000,
    sustainedDurationMinutes: 5,
    maxTaskRetryBudget: 3,
  };
  try {
    const raw = localStorage.getItem(SMART_PAUSE_CONFIG_KEY);
    if (!raw) return defaultSmartPause;
    const parsed = JSON.parse(raw);
    return {
      ...defaultSmartPause,
      ...parsed,
    };
  } catch {
    return defaultSmartPause;
  }
}

export function saveSmartPauseConfig(config: SmartPauseConfig): void {
  try {
    localStorage.setItem(SMART_PAUSE_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore
  }
}


