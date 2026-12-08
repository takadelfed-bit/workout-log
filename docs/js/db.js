/**
 * db.js
 * IndexedDB による端末内永続化レイヤー
 * 生データのみ保存し、将来のGoogleドライブ同期に備えて clean なレコード構造を維持する。
 */

import {
  createInitialExercises,
  sanitizeExercise,
  sanitizeFeedbackNote,
  sanitizeSession,
  nowISO,
} from "./domain.js";

const DB_NAME = "workout_log_db";
const DB_VERSION = 1;
const STORES = {
  EXERCISES: "exercises",
  SESSIONS: "sessions",
  FEEDBACK: "feedbackNotes",
  META: "meta",
};

let dbPromise = null;

function openDatabase() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.EXERCISES)) {
        db.createObjectStore(STORES.EXERCISES, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORES.SESSIONS)) {
        const sessionStore = db.createObjectStore(STORES.SESSIONS, { keyPath: "id" });
        sessionStore.createIndex("by_date", "date", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.FEEDBACK)) {
        db.createObjectStore(STORES.FEEDBACK, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORES.META)) {
        db.createObjectStore(STORES.META, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB を開けませんでした"));
  });
  return dbPromise;
}

function txPromise(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB トランザクションエラー"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB トランザクション中断"));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB リクエストエラー"));
  });
}

export async function initDatabase() {
  const db = await openDatabase();
  const tx = db.transaction([STORES.EXERCISES, STORES.META], "readwrite");
  const metaStore = tx.objectStore(STORES.META);
  const exStore = tx.objectStore(STORES.EXERCISES);

  const initialized = await reqPromise(metaStore.get("initialized"));
  if (!initialized) {
    const existing = await reqPromise(exStore.getAll());
    if (existing.length === 0) {
      const seeds = createInitialExercises(nowISO());
      for (const ex of seeds) {
        exStore.put(ex);
      }
    }
    metaStore.put({ key: "initialized", value: true, updatedAt: nowISO() });
  }
  await txPromise(tx);
  return db;
}

export async function loadAllData() {
  const db = await initDatabase();
  const tx = db.transaction(
    [STORES.EXERCISES, STORES.SESSIONS, STORES.FEEDBACK, STORES.META],
    "readonly"
  );
  const [exercises, sessions, feedbackNotes, metaList] = await Promise.all([
    reqPromise(tx.objectStore(STORES.EXERCISES).getAll()),
    reqPromise(tx.objectStore(STORES.SESSIONS).getAll()),
    reqPromise(tx.objectStore(STORES.FEEDBACK).getAll()),
    reqPromise(tx.objectStore(STORES.META).getAll()),
  ]);
  await txPromise(tx);

  const meta = {};
  for (const item of metaList) {
    meta[item.key] = item.value;
  }

  return {
    exercises: exercises.sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name, "ja")),
    sessions,
    feedbackNotes: feedbackNotes.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || "")),
    meta,
  };
}

export async function saveExercise(exercise) {
  const db = await initDatabase();
  const clean = sanitizeExercise({ ...exercise, updatedAt: nowISO() }, exercise.order);
  const tx = db.transaction(STORES.EXERCISES, "readwrite");
  tx.objectStore(STORES.EXERCISES).put(clean);
  await txPromise(tx);
  return clean;
}

export async function saveExercisesBulk(exercises) {
  const db = await initDatabase();
  const tx = db.transaction(STORES.EXERCISES, "readwrite");
  const store = tx.objectStore(STORES.EXERCISES);
  const cleaned = exercises.map((ex, idx) =>
    sanitizeExercise({ ...ex, updatedAt: nowISO() }, idx + 1)
  );
  for (const ex of cleaned) {
    store.put(ex);
  }
  await txPromise(tx);
  return cleaned;
}

export async function deleteExerciseRecord(id) {
  const db = await initDatabase();
  const tx = db.transaction(STORES.EXERCISES, "readwrite");
  tx.objectStore(STORES.EXERCISES).delete(id);
  await txPromise(tx);
}

export async function saveSession(session) {
  const db = await initDatabase();
  const clean = sanitizeSession({ ...session, updatedAt: nowISO() });
  const tx = db.transaction(STORES.SESSIONS, "readwrite");
  tx.objectStore(STORES.SESSIONS).put(clean);
  await txPromise(tx);
  return clean;
}

export async function deleteSessionRecord(id) {
  const db = await initDatabase();
  const tx = db.transaction(STORES.SESSIONS, "readwrite");
  tx.objectStore(STORES.SESSIONS).delete(id);
  await txPromise(tx);
}

export async function saveFeedbackNote(note) {
  const db = await initDatabase();
  const clean = sanitizeFeedbackNote({ ...note, updatedAt: nowISO() });
  const tx = db.transaction(STORES.FEEDBACK, "readwrite");
  tx.objectStore(STORES.FEEDBACK).put(clean);
  await txPromise(tx);
  return clean;
}

export async function deleteFeedbackNoteRecord(id) {
  const db = await initDatabase();
  const tx = db.transaction(STORES.FEEDBACK, "readwrite");
  tx.objectStore(STORES.FEEDBACK).delete(id);
  await txPromise(tx);
}

export async function setMetaValue(key, value) {
  const db = await initDatabase();
  const tx = db.transaction(STORES.META, "readwrite");
  tx.objectStore(STORES.META).put({ key, value, updatedAt: nowISO() });
  await txPromise(tx);
}

export async function replaceAllData({ exercises, sessions, feedbackNotes }) {
  const db = await initDatabase();
  const tx = db.transaction(
    [STORES.EXERCISES, STORES.SESSIONS, STORES.FEEDBACK, STORES.META],
    "readwrite"
  );
  const exStore = tx.objectStore(STORES.EXERCISES);
  const sesStore = tx.objectStore(STORES.SESSIONS);
  const fbStore = tx.objectStore(STORES.FEEDBACK);
  const metaStore = tx.objectStore(STORES.META);

  exStore.clear();
  sesStore.clear();
  fbStore.clear();

  for (let i = 0; i < exercises.length; i += 1) {
    exStore.put(sanitizeExercise(exercises[i], i + 1));
  }
  for (const s of sessions) {
    sesStore.put(sanitizeSession(s));
  }
  for (const fb of feedbackNotes) {
    fbStore.put(sanitizeFeedbackNote(fb));
  }
  metaStore.put({ key: "initialized", value: true, updatedAt: nowISO() });
  await txPromise(tx);
}

export async function mergeImportedData({ exercises = [], sessions = [], feedbackNotes = [] }) {
  const current = await loadAllData();
  const db = await initDatabase();
  const tx = db.transaction(
    [STORES.EXERCISES, STORES.SESSIONS, STORES.FEEDBACK],
    "readwrite"
  );
  const exStore = tx.objectStore(STORES.EXERCISES);
  const sesStore = tx.objectStore(STORES.SESSIONS);
  const fbStore = tx.objectStore(STORES.FEEDBACK);

  const existingExById = new Map(current.exercises.map((e) => [e.id, e]));
  const existingExByName = new Map(
    current.exercises.map((e) => [e.name.trim().toLowerCase(), e])
  );
  const idRemap = new Map();
  let nextOrder =
    current.exercises.reduce((max, e) => Math.max(max, Number(e.order) || 0), 0) + 1;

  for (const incoming of exercises) {
    const clean = sanitizeExercise(incoming, nextOrder);
    if (existingExById.has(clean.id)) {
      const existing = existingExById.get(clean.id);
      const merged = {
        ...existing,
        ...clean,
        settingNote: clean.settingNote || existing.settingNote,
      };
      exStore.put(merged);
      idRemap.set(clean.id, existing.id);
    } else if (existingExByName.has(clean.name.toLowerCase())) {
      const existing = existingExByName.get(clean.name.toLowerCase());
      idRemap.set(clean.id, existing.id);
      if (clean.settingNote && !existing.settingNote) {
        exStore.put({ ...existing, settingNote: clean.settingNote, updatedAt: nowISO() });
      }
    } else {
      clean.order = nextOrder++;
      exStore.put(clean);
      existingExById.set(clean.id, clean);
      existingExByName.set(clean.name.toLowerCase(), clean);
      idRemap.set(clean.id, clean.id);
    }
  }

  for (const s of sessions) {
    const clean = sanitizeSession(s);
    clean.entries = clean.entries.map((entry) => ({
      ...entry,
      exerciseId: idRemap.get(entry.exerciseId) || entry.exerciseId,
    }));
    sesStore.put(clean);
  }

  for (const fb of feedbackNotes) {
    fbStore.put(sanitizeFeedbackNote(fb));
  }

  await txPromise(tx);
}
