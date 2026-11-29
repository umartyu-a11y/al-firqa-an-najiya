import { isSupabaseConfigured } from './supabaseConfig';

const DB_NAME = 'affn-offline-audio';
const DB_VERSION = 1;
const STORE_NAME = 'lectures';

export type OfflineAudioRecord = {
  lectureId: string;
  title: string;
  sourceUrl: string;
  blob: Blob;
  size: number;
  savedAt: string;
};

export type AudioDownloadProgress = { loaded: number; total: number | null };

type AudioTicketResponse = { proxyUrl?: string; error?: string };

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('Локальное хранилище аудио не поддерживается этим браузером.'));
  if (!databasePromise) {
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME, { keyPath: 'lectureId' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Не удалось открыть локальное хранилище аудио.'));
      request.onblocked = () => reject(new Error('Закройте другую вкладку приложения и попробуйте снова.'));
    });
    databasePromise = opening.catch((error) => {
      databasePromise = null;
      throw error;
    });
  }
  return databasePromise!;
}

export async function getOfflineAudio(lectureId: string): Promise<OfflineAudioRecord | null> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const request = transaction.objectStore(STORE_NAME).get(lectureId);
    request.onsuccess = () => resolve((request.result as OfflineAudioRecord | undefined) || null);
    request.onerror = () => reject(request.error || new Error('Не удалось прочитать офлайн-аудио.'));
  });
}

async function saveRecord(record: OfflineAudioRecord) {
  const database = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).put(record);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Не удалось сохранить аудио на устройство.'));
    transaction.onabort = () => reject(transaction.error || new Error('Сохранение аудио было прервано.'));
  });
}

export async function deleteOfflineAudio(lectureId: string) {
  const database = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).delete(lectureId);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Не удалось удалить аудио с устройства.'));
    transaction.onabort = () => reject(transaction.error || new Error('Удаление аудио было прервано.'));
  });
}

async function createProxyUrl(audioUrl: string) {
  if (!isSupabaseConfigured) throw new Error('Для скачивания аудио не настроено подключение к Supabase.');
  const { supabase } = await import('./supabase');
  if (!supabase) throw new Error('Для скачивания аудио не настроено подключение к Supabase.');
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Войдите в аккаунт, чтобы скачивать аудио для офлайн-прослушивания.');
  const { data, error } = await supabase.functions.invoke<AudioTicketResponse>('audio-library', {
    body: { action: 'create-proxy-ticket', audioUrl }
  });
  if (error) throw new Error(error.message || 'Не удалось подготовить аудио для скачивания.');
  if (!data?.proxyUrl) throw new Error(data?.error || 'Не удалось подготовить аудио для скачивания.');
  return data.proxyUrl;
}

async function checkStorageCapacity(expectedBytes: number | null) {
  if (typeof navigator.storage?.estimate !== 'function') return;
  const { quota, usage } = await navigator.storage.estimate();
  if (!quota || usage === undefined) return;
  const available = Math.max(0, quota - usage);
  if (expectedBytes !== null && expectedBytes > available * 0.95) {
    throw new Error('На устройстве недостаточно места.');
  }
}

export async function downloadLectureAudio(
  lectureId: string,
  title: string,
  audioUrl: string,
  onProgress: (progress: AudioDownloadProgress) => void,
  signal: AbortSignal
): Promise<OfflineAudioRecord> {
  if (!navigator.onLine) throw new Error('Для первого скачивания нужно подключение к интернету.');
  if (typeof indexedDB === 'undefined' || typeof Blob === 'undefined') throw new Error('Этот браузер не поддерживает сохранение аудио для офлайн-прослушивания.');

  const proxyUrl = await createProxyUrl(audioUrl);
  const response = await fetch(proxyUrl, { signal });
  if (!response.ok || !response.body) throw new Error('Не удалось скачать аудиозапись. Проверьте соединение и попробуйте снова.');

  const totalHeader = Number(response.headers.get('Content-Length'));
  const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : null;
  await checkStorageCapacity(total);
  try { await navigator.storage?.persist?.(); } catch { /* The browser may decide persistence itself. */ }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  try {
    while (true) {
      if (signal.aborted) throw new DOMException('Download cancelled', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      loaded += value.byteLength;
      onProgress({ loaded, total });
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }

  if (!loaded) throw new Error('Сервер вернул пустой аудиофайл.');
  if (total !== null && loaded !== total) throw new Error('Аудиофайл загрузился не полностью. Проверьте соединение и повторите загрузку.');

  const blob = new Blob(chunks as unknown as BlobPart[], { type: response.headers.get('Content-Type') || 'audio/mpeg' });
  const record: OfflineAudioRecord = { lectureId, title, sourceUrl: audioUrl, blob, size: blob.size, savedAt: new Date().toISOString() };
  try {
    await saveRecord(record);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      throw new Error('На устройстве недостаточно места.');
    }
    throw error;
  }
  window.dispatchEvent(new CustomEvent('affn-offline-audio-updated', { detail: { lectureId } }));
  return record;
}

export const formatAudioSize = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 МБ';
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} МБ`;
};
