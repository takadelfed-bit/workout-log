/**
 * io.js
 * JSON / CSV エクスポート＆インポート、iPhone共有シート・保存・コピー処理
 */

import {
  APP_NAME,
  SCHEMA_VERSION,
  compareSessionsAsc,
  generateId,
  nowISO,
  parseISODate,
  sanitizeExercise,
  sanitizeFeedbackNote,
  sanitizeSession,
  sanitizeSet,
  todayISO,
} from "./domain.js";

export const CSV_HEADERS = [
  "date",
  "session_id",
  "session_label",
  "session_note",
  "exercise_name",
  "body_part",
  "is_bodyweight",
  "set_number",
  "weight_kg",
  "reps",
  "exercise_note",
];

/**
 * Muse 読み取り・完全バックアップ用の素直な生データ JSON オブジェクトを構築
 */
export function buildExportJsonObject({ exercises, sessions, feedbackNotes }) {
  const cleanExercises = [...exercises]
    .sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name, "ja"))
    .map((ex, idx) => sanitizeExercise(ex, idx + 1));

  const cleanSessions = [...sessions]
    .sort(compareSessionsAsc)
    .map((s) => sanitizeSession(s));

  const cleanFeedback = [...feedbackNotes]
    .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""))
    .map((fb) => sanitizeFeedbackNote(fb));

  return {
    schemaVersion: SCHEMA_VERSION,
    appName: APP_NAME,
    exportedAt: nowISO(),
    exercises: cleanExercises,
    sessions: cleanSessions,
    feedbackNotes: cleanFeedback,
  };
}

export function serializeExportJson(state) {
  return JSON.stringify(buildExportJsonObject(state), null, 2);
}

/**
 * JSON インポートのパース＆検証
 */
export function parseImportJson(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`JSON の形式が正しくありません: ${err.message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("JSON のルートはオブジェクトである必要があります。");
  }

  const warnings = [];
  if (raw.schemaVersion && Number(raw.schemaVersion) > SCHEMA_VERSION) {
    warnings.push(`新しいバージョン (v${raw.schemaVersion}) のデータですが可能な範囲で読み込みます。`);
  }

  const rawExercises = Array.isArray(raw.exercises) ? raw.exercises : [];
  const rawSessions = Array.isArray(raw.sessions) ? raw.sessions : [];
  const rawFeedback = Array.isArray(raw.feedbackNotes) ? raw.feedbackNotes : [];

  const exercises = rawExercises
    .filter((e) => e && typeof e.name === "string" && e.name.trim())
    .map((e, idx) => sanitizeExercise(e, idx + 1));

  const sessions = rawSessions
    .filter((s) => s && typeof s.date === "string" && parseISODate(s.date))
    .map((s) => sanitizeSession(s));

  if (rawSessions.length !== sessions.length) {
    warnings.push(`日付形式が不正なセッション ${rawSessions.length - sessions.length} 件をスキップしました。`);
  }

  const feedbackNotes = rawFeedback
    .filter((f) => f && typeof f.text === "string" && f.text.trim())
    .map((f) => sanitizeFeedbackNote(f));

  const totalSets = sessions.reduce(
    (sum, s) => sum + s.entries.reduce((eSum, e) => eSum + e.sets.length, 0),
    0
  );

  return {
    data: { exercises, sessions, feedbackNotes },
    summary: {
      exerciseCount: exercises.length,
      sessionCount: sessions.length,
      setCount: totalSets,
      feedbackCount: feedbackNotes.length,
    },
    warnings,
  };
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * 全セット記録を 1行=1セット の CSV（UTF-8 BOM付）に変換
 */
export function serializeExportCsv({ exercises, sessions }) {
  const exMap = new Map(exercises.map((e) => [e.id, e]));
  const rows = [CSV_HEADERS.join(",")];
  const sortedSessions = [...sessions].sort(compareSessionsAsc);

  for (const session of sortedSessions) {
    for (const entry of session.entries || []) {
      const ex = exMap.get(entry.exerciseId);
      const exName = ex ? ex.name : entry.exerciseId;
      const bodyPart = ex ? ex.bodyPart : "その他";
      const isBw = ex ? ex.isBodyweight : false;
      const sets = Array.isArray(entry.sets) ? entry.sets : [];

      if (sets.length === 0) continue;
      sets.forEach((set, idx) => {
        const cleanSet = sanitizeSet(set);
        if (cleanSet.reps === null || cleanSet.reps <= 0) return;
        const cells = [
          session.date,
          session.id,
          session.label || "",
          session.note || "",
          exName,
          bodyPart,
          isBw ? "true" : "false",
          idx + 1,
          cleanSet.weightKg === null ? "" : cleanSet.weightKg,
          cleanSet.reps,
          entry.note || "",
        ];
        rows.push(cells.map(escapeCsvCell).join(","));
      });
    }
  }

  return "\uFEFF" + rows.join("\r\n") + "\r\n";
}

/**
 * RFC 4180 準拠の CSV パーサー（引用符内改行・カンマ・エスケープ対応）
 */
export function parseCsvRows(rawText) {
  const text = rawText.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

function normalizeDateCandidate(str) {
  const trimmed = String(str || "").trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\//g, "-").slice(0, 10);
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(normalized);
  if (!match) return null;
  const iso = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  return parseISODate(iso) ? iso : null;
}

function resolveColumnIndex(headers, aliases) {
  const lowerHeaders = headers.map((h) => h.trim().toLowerCase());
  for (const alias of aliases) {
    const idx = lowerHeaders.indexOf(alias.toLowerCase());
    if (idx !== -1) return idx;
  }
  return -1;
}

/**
 * CSV インポート（エクスポート形式＋簡易的な日付・種目・重量・回数 CSV に対応）
 */
export function parseImportCsv(text, existingExercises = []) {
  const rows = parseCsvRows(text);
  if (rows.length < 2) {
    throw new Error("CSV にヘッダー行とデータ行が必要です。");
  }

  const headers = rows[0];
  const col = {
    date: resolveColumnIndex(headers, ["date", "日付"]),
    sessionId: resolveColumnIndex(headers, ["session_id", "sessionid", "セッションid"]),
    sessionLabel: resolveColumnIndex(headers, ["session_label", "sessionlabel", "セッション名", "ラベル"]),
    sessionNote: resolveColumnIndex(headers, ["session_note", "sessionnote", "セッションメモ"]),
    exerciseName: resolveColumnIndex(headers, ["exercise_name", "exercise", "種目", "種目名"]),
    bodyPart: resolveColumnIndex(headers, ["body_part", "bodypart", "部位"]),
    isBodyweight: resolveColumnIndex(headers, ["is_bodyweight", "bodyweight", "自重"]),
    weightKg: resolveColumnIndex(headers, ["weight_kg", "weight", "重量", "重さ", "重量kg"]),
    reps: resolveColumnIndex(headers, ["reps", "回数", "レップ"]),
    exerciseNote: resolveColumnIndex(headers, ["exercise_note", "note", "メモ", "種目メモ"]),
  };

  if (col.date === -1 || col.exerciseName === -1 || col.reps === -1) {
    throw new Error(
      "CSV に必須列（date / exercise_name / reps、または 日付 / 種目 / 回数）が見つかりません。"
    );
  }

  const exByName = new Map();
  let nextOrder = 1;
  for (const ex of existingExercises) {
    exByName.set(ex.name.trim().toLowerCase(), ex);
    nextOrder = Math.max(nextOrder, (Number(ex.order) || 0) + 1);
  }

  const newExercises = [];
  const sessionsMap = new Map();
  const warnings = [];
  let setCount = 0;

  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const getCell = (idx) => (idx >= 0 && idx < r.length ? r[idx].trim() : "");

    const dateISO = normalizeDateCandidate(getCell(col.date));
    const exerciseName = getCell(col.exerciseName);
    const repsRaw = getCell(col.reps);
    const repsNum = Math.round(Number(repsRaw));

    if (!dateISO || !exerciseName || !Number.isFinite(repsNum) || repsNum <= 0) {
      warnings.push(`${i + 1}行目をスキップしました（日付・種目名・回数のいずれかが不正）。`);
      continue;
    }

    const weightRaw = getCell(col.weightKg);
    let weightKg = null;
    if (weightRaw !== "" && weightRaw !== "自重" && weightRaw !== "-") {
      const parsedW = Number(weightRaw);
      if (Number.isFinite(parsedW) && parsedW >= 0) {
        weightKg = Math.round(parsedW * 100) / 100;
      }
    }

    const isBwRaw = getCell(col.isBodyweight).toLowerCase();
    const isBwFlag =
      isBwRaw === "true" || isBwRaw === "1" || isBwRaw === "yes" || isBwRaw === "自重";
    const bodyPart = getCell(col.bodyPart) || "その他";

    const exKey = exerciseName.toLowerCase();
    let exercise = exByName.get(exKey);
    if (!exercise) {
      exercise = sanitizeExercise(
        {
          id: generateId("ex"),
          name: exerciseName,
          bodyPart,
          isBodyweight: isBwFlag || (col.isBodyweight === -1 && weightKg === null),
          order: nextOrder++,
        },
        nextOrder
      );
      exByName.set(exKey, exercise);
      newExercises.push(exercise);
    }

    const rawSessionId = getCell(col.sessionId);
    const sessionLabel = getCell(col.sessionLabel);
    const sessionNote = getCell(col.sessionNote);
    const sessionKey = rawSessionId || `${dateISO}__${sessionLabel}`;

    if (!sessionsMap.has(sessionKey)) {
      sessionsMap.set(
        sessionKey,
        sanitizeSession({
          id: rawSessionId || generateId("ses"),
          date: dateISO,
          label: sessionLabel,
          note: sessionNote,
          entries: [],
        })
      );
    }

    const session = sessionsMap.get(sessionKey);
    if (sessionNote && !session.note) {
      session.note = sessionNote;
    }

    const exerciseNote = getCell(col.exerciseNote);
    let entry = session.entries.find((e) => e.exerciseId === exercise.id);
    if (!entry) {
      entry = {
        id: generateId("ent"),
        exerciseId: exercise.id,
        note: exerciseNote,
        sets: [],
      };
      session.entries.push(entry);
    } else if (exerciseNote && !entry.note) {
      entry.note = exerciseNote;
    }

    entry.sets.push(sanitizeSet({ weightKg, reps: repsNum }));
    setCount += 1;
  }

  const sessions = Array.from(sessionsMap.values()).sort(compareSessionsAsc);
  if (sessions.length === 0) {
    throw new Error("取り込み可能なセット行が1件も見つかりませんでした。");
  }

  return {
    data: {
      exercises: newExercises,
      sessions,
      feedbackNotes: [],
    },
    summary: {
      newExerciseCount: newExercises.length,
      sessionCount: sessions.length,
      setCount,
    },
    warnings,
  };
}

export function buildExportFilename(ext) {
  const stamp = todayISO().replace(/-/g, "");
  return `workout-log-${stamp}.${ext}`;
}

export function downloadTextFile({ filename, content, mimeType }) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function shareTextFile({ filename, content, mimeType, title }) {
  const blob = new Blob([content], { type: mimeType });
  const file = new File([blob], filename, { type: mimeType });

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function" &&
    navigator.canShare({ files: [file] })
  ) {
    await navigator.share({
      title: title || filename,
      files: [file],
    });
    return "shared";
  }

  downloadTextFile({ filename, content, mimeType });
  return "downloaded";
}

export async function copyTextToClipboard(text) {
  if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  document.body.removeChild(textarea);
}
