import { DailyAstroMetrics } from "./astroEngine";

const DB_NAME = "galendar";
const STORE_NAME = "night_predictions";
const DB_VERSION = 2;

let database: IDBDatabase | null = null;

const openDatabase = (): Promise<IDBDatabase> => {
  if (database) return Promise.resolve(database);
  if (typeof window === "undefined") return Promise.reject(new Error("IndexedDB requires a browser"));

  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME, { keyPath: "key" });
    };
    request.onsuccess = () => {
      database = request.result;
      resolve(request.result);
    };
  });
};

export const getCacheKey = (
  latitude: number,
  longitude: number,
  elevation: number,
  timezone: string,
  bortle: number,
  horizon: number,
  date: string
) => `prediction-v8:${latitude.toFixed(4)}:${longitude.toFixed(4)}:${elevation}:${timezone}:${bortle}:${horizon}:${date}`;

export const getCachedMetrics = async (key: string): Promise<DailyAstroMetrics | null> => {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result?.metrics ?? null);
    });
  } catch {
    return null;
  }
};

export const cacheMetrics = async (key: string, metrics: DailyAstroMetrics): Promise<void> => {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).put({ key, metrics, cachedAt: Date.now() });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve();
    });
  } catch {
    // The app remains usable when private browsing disables IndexedDB.
  }
};
