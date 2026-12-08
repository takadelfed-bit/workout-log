/**
 * domain.js
 * 生データ定義・初期種目・表示時計算（推定1RM / 前回記録 / 通算ベスト / サマリー）
 * 集計値は一切保存せず、すべてこのモジュールの純粋関数で算出する。
 */

export const SCHEMA_VERSION = 1;
export const APP_NAME = "WorkoutLog";

export const DEFAULT_BODY_PARTS = ["胸", "背中", "脚", "肩", "腕", "腹", "その他"];

export const INITIAL_EXERCISES_TEMPLATE = [
  { id: "ex_bench_press", name: "ベンチプレス", bodyPart: "胸", isBodyweight: false },
  { id: "ex_chest_press", name: "チェストプレス", bodyPart: "胸", isBodyweight: false },
  { id: "ex_pec_fly", name: "ペックフライ", bodyPart: "胸", isBodyweight: false },
  { id: "ex_pull_up", name: "懸垂", bodyPart: "背中", isBodyweight: true },
  { id: "ex_lat_pulldown", name: "ラットプルダウン", bodyPart: "背中", isBodyweight: false },
  { id: "ex_pulley_row", name: "プーリーロー", bodyPart: "背中", isBodyweight: false },
  { id: "ex_deadlift", name: "デッドリフト", bodyPart: "背中", isBodyweight: false },
  { id: "ex_squat", name: "スクワット", bodyPart: "脚", isBodyweight: false },
  { id: "ex_leg_press", name: "レッグプレス", bodyPart: "脚", isBodyweight: false },
  { id: "ex_leg_curl", name: "レッグカール", bodyPart: "脚", isBodyweight: false },
  { id: "ex_leg_extension", name: "レッグエクステンション", bodyPart: "脚", isBodyweight: false },
  { id: "ex_bulgarian_squat", name: "ブルガリアンスクワット", bodyPart: "脚", isBodyweight: false },
  { id: "ex_side_raise", name: "サイドレイズ", bodyPart: "肩", isBodyweight: false },
  { id: "ex_rotator_cuff", name: "ローテーターカフ", bodyPart: "肩", isBodyweight: false },
  { id: "ex_cable_pressdown", name: "ケーブルプレスダウン", bodyPart: "腕", isBodyweight: false },
  { id: "ex_incline_db_curl", name: "インクラインダンベルカール", bodyPart: "腕", isBodyweight: false },
  { id: "ex_ab_roller", name: "アブローラー", bodyPart: "腹", isBodyweight: true },
];

export function createInitialExercises(timestamp = nowISO()) {
  return INITIAL_EXERCISES_TEMPLATE.map((item, index) => ({
    id: item.id,
    name: item.name,
    bodyPart: item.bodyPart,
    isBodyweight: item.isBodyweight,
    settingNote: "",
    order: index + 1,
    archived: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
}

export function generateId(prefix = "id") {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function nowISO() {
  return new Date().toISOString();
}

export function todayISO(dateObj = new Date()) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function parseISODate(isoDate) {
  if (!isoDate || typeof isoDate !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(year, month - 1, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    return null;
  }
  return dt;
}

export function formatDateSlash(isoDate) {
  if (!isoDate) return "";
  return isoDate.replace(/-/g, "/");
}

export function formatDateWithWeekday(isoDate) {
  const dt = parseISODate(isoDate);
  if (!dt) return isoDate || "";
  const weekdays = ["日", "月", "火", "水", "木", "金", "土"];
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}/${m}/${d} (${weekdays[dt.getDay()]})`;
}

export function formatDateTimeShort(isoTimestamp) {
  if (!isoTimestamp) return "";
  const dt = new Date(isoTimestamp);
  if (Number.isNaN(dt.getTime())) return isoTimestamp;
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  return `${y}/${m}/${d} ${hh}:${mm}`;
}

export function diffDaysISO(fromISO, toISO) {
  const from = parseISODate(fromISO);
  const to = parseISODate(toISO);
  if (!from || !to) return null;
  const msPerDay = 24 * 60 * 60 * 1000;
  return Math.round((to.getTime() - from.getTime()) / msPerDay);
}

export function formatRelativeDays(isoDate, referenceISO = todayISO()) {
  if (!isoDate) return "未記録";
  const diff = diffDaysISO(isoDate, referenceISO);
  if (diff === null) return isoDate;
  if (diff === 0) return "今日";
  if (diff === 1) return "昨日";
  if (diff > 1) return `${diff}日前`;
  return `${Math.abs(diff)}日後`;
}

/**
 * 推定1RM計算（Epley式）
 * - 回数 === 1 のときは重量そのまま（実測値）
 * - 回数 >= 2 のときは 重量 × (1 + 回数 / 30)
 * - 重量なし（自重）または無効値は null
 */
export function calculateEstimated1RM(weightKg, reps) {
  if (weightKg === null || weightKg === undefined || weightKg === "") return null;
  if (reps === null || reps === undefined || reps === "") return null;
  const w = Number(weightKg);
  const r = Number(reps);
  if (!Number.isFinite(w) || !Number.isFinite(r) || w <= 0 || r <= 0) return null;
  if (r === 1) return w;
  return w * (1 + r / 30);
}

export function round1(num) {
  if (num === null || num === undefined || !Number.isFinite(num)) return null;
  return Math.round(num * 10) / 10;
}

export function formatNumber1(num) {
  if (num === null || num === undefined || !Number.isFinite(Number(num))) return "-";
  return Number(num).toFixed(1);
}

export function formatWeightCompact(weightKg) {
  if (weightKg === null || weightKg === undefined || weightKg === "") return "自重";
  const w = Number(weightKg);
  if (!Number.isFinite(w)) return "自重";
  return Number.isInteger(w) ? `${w.toFixed(1)}` : `${Math.round(w * 100) / 100}`;
}

export function isValidRecordedSet(set) {
  if (!set) return false;
  const reps = Number(set.reps);
  if (!Number.isFinite(reps) || reps <= 0) return false;
  if (set.weightKg !== null && set.weightKg !== undefined && set.weightKg !== "") {
    const w = Number(set.weightKg);
    if (!Number.isFinite(w) || w < 0) return false;
  }
  return true;
}

export function sanitizeSet(set) {
  let weightKg = null;
  if (set && set.weightKg !== null && set.weightKg !== undefined && set.weightKg !== "") {
    const parsedW = Number(set.weightKg);
    if (Number.isFinite(parsedW) && parsedW >= 0) {
      weightKg = Math.round(parsedW * 100) / 100;
    }
  }
  let reps = null;
  if (set && set.reps !== null && set.reps !== undefined && set.reps !== "") {
    const parsedR = Math.round(Number(set.reps));
    if (Number.isFinite(parsedR) && parsedR >= 0) {
      reps = parsedR;
    }
  }
  return { weightKg, reps };
}

export function sanitizeSession(session) {
  const now = nowISO();
  return {
    id: session.id || generateId("ses"),
    date: session.date || todayISO(),
    label: typeof session.label === "string" ? session.label.trim() : "",
    note: typeof session.note === "string" ? session.note : "",
    entries: Array.isArray(session.entries)
      ? session.entries.map((entry) => ({
          id: entry.id || generateId("ent"),
          exerciseId: String(entry.exerciseId || ""),
          note: typeof entry.note === "string" ? entry.note : "",
          sets: Array.isArray(entry.sets) ? entry.sets.map(sanitizeSet) : [],
        }))
      : [],
    createdAt: session.createdAt || now,
    updatedAt: session.updatedAt || now,
  };
}

export function sanitizeExercise(exercise, fallbackOrder = 999) {
  const now = nowISO();
  return {
    id: exercise.id || generateId("ex"),
    name: String(exercise.name || "").trim(),
    bodyPart: String(exercise.bodyPart || "その他").trim() || "その他",
    isBodyweight: Boolean(exercise.isBodyweight),
    settingNote: typeof exercise.settingNote === "string" ? exercise.settingNote : "",
    order: Number.isFinite(Number(exercise.order)) ? Number(exercise.order) : fallbackOrder,
    archived: Boolean(exercise.archived),
    createdAt: exercise.createdAt || now,
    updatedAt: exercise.updatedAt || now,
  };
}

export function sanitizeFeedbackNote(note) {
  const now = nowISO();
  return {
    id: note.id || generateId("fb"),
    text: String(note.text || "").trim(),
    status: note.status === "done" ? "done" : "open",
    createdAt: note.createdAt || now,
    updatedAt: note.updatedAt || now,
  };
}

export function compareSessionsAsc(a, b) {
  if (a.date !== b.date) return a.date.localeCompare(b.date);
  const ca = a.createdAt || "";
  const cb = b.createdAt || "";
  if (ca !== cb) return ca.localeCompare(cb);
  return (a.id || "").localeCompare(b.id || "");
}

export function compareSessionsDesc(a, b) {
  return compareSessionsAsc(b, a);
}

export function getSessionsForDate(sessions, isoDate) {
  return sessions.filter((s) => s.date === isoDate).sort(compareSessionsAsc);
}

export function getSessionDisplayTitle(session, indexInDay = 0, totalInDay = 1) {
  if (session.label && session.label.trim()) {
    return session.label.trim();
  }
  return totalInDay > 1 ? `セッション ${indexInDay + 1}` : "セッション 1";
}

export function sessionHasRecordedData(session) {
  if (!session) return false;
  if (session.note && session.note.trim()) return true;
  if (!Array.isArray(session.entries)) return false;
  return session.entries.some(
    (entry) =>
      (entry.note && entry.note.trim()) ||
      (Array.isArray(entry.sets) && entry.sets.some(isValidRecordedSet))
  );
}

export function getSessionSummary(session) {
  const entries = Array.isArray(session?.entries) ? session.entries : [];
  let setCount = 0;
  let totalReps = 0;
  let totalVolumeKg = 0;
  for (const entry of entries) {
    for (const set of entry.sets || []) {
      if (!isValidRecordedSet(set)) continue;
      setCount += 1;
      const reps = Number(set.reps);
      totalReps += reps;
      if (set.weightKg !== null && set.weightKg !== undefined && Number(set.weightKg) > 0) {
        totalVolumeKg += Number(set.weightKg) * reps;
      }
    }
  }
  return {
    exerciseCount: entries.length,
    setCount,
    totalReps,
    totalVolumeKg: Math.round(totalVolumeKg * 10) / 10,
  };
}

/**
 * 指定セッションより前の直近記録を取得（同日の先に行われたセッションも含む）
 */
export function getPreviousExerciseRecord(sessions, exerciseId, currentSession = null) {
  const sortedDesc = [...sessions].sort(compareSessionsDesc);
  for (const session of sortedDesc) {
    if (currentSession) {
      if (session.id === currentSession.id) continue;
      if (compareSessionsAsc(session, currentSession) >= 0) continue;
    }
    const entry = (session.entries || []).find((e) => e.exerciseId === exerciseId);
    if (!entry) continue;
    const validSets = (entry.sets || []).filter(isValidRecordedSet);
    if (validSets.length === 0) continue;
    return {
      sessionId: session.id,
      date: session.date,
      label: session.label || "",
      note: entry.note || "",
      sets: validSets.map(sanitizeSet),
    };
  }
  return null;
}

/**
 * 種目の通算ベストを全セッションの生データから算出
 */
export function getExerciseAllTimeBest(sessions, exerciseId) {
  let maxWeightKg = null;
  let maxWeightReps = null;
  let maxWeightDate = null;

  let maxEstimated1RM = null;
  let max1RMWeightKg = null;
  let max1RMReps = null;
  let max1RMDate = null;

  let maxBodyweightReps = null;
  let maxBodyweightDate = null;

  let maxRepsAny = null;
  let totalSessions = 0;
  let totalSets = 0;

  const sortedAsc = [...sessions].sort(compareSessionsAsc);
  for (const session of sortedAsc) {
    const entry = (session.entries || []).find((e) => e.exerciseId === exerciseId);
    if (!entry) continue;
    const validSets = (entry.sets || []).filter(isValidRecordedSet);
    if (validSets.length === 0) continue;
    totalSessions += 1;

    for (const set of validSets) {
      totalSets += 1;
      const reps = Number(set.reps);
      const hasWeight =
        set.weightKg !== null && set.weightKg !== undefined && Number(set.weightKg) > 0;

      if (maxRepsAny === null || reps > maxRepsAny) {
        maxRepsAny = reps;
      }

      if (hasWeight) {
        const w = Number(set.weightKg);
        if (
          maxWeightKg === null ||
          w > maxWeightKg ||
          (w === maxWeightKg && reps > (maxWeightReps || 0))
        ) {
          maxWeightKg = w;
          maxWeightReps = reps;
          maxWeightDate = session.date;
        }
        const e1rm = calculateEstimated1RM(w, reps);
        if (e1rm !== null && (maxEstimated1RM === null || e1rm > maxEstimated1RM)) {
          maxEstimated1RM = e1rm;
          max1RMWeightKg = w;
          max1RMReps = reps;
          max1RMDate = session.date;
        }
      } else {
        if (maxBodyweightReps === null || reps > maxBodyweightReps) {
          maxBodyweightReps = reps;
          maxBodyweightDate = session.date;
        }
      }
    }
  }

  return {
    maxWeightKg,
    maxWeightReps,
    maxWeightDate,
    maxEstimated1RM: maxEstimated1RM !== null ? round1(maxEstimated1RM) : null,
    max1RMWeightKg,
    max1RMReps,
    max1RMDate,
    maxBodyweightReps,
    maxBodyweightDate,
    maxRepsAny,
    totalSessions,
    totalSets,
  };
}

/**
 * 種目の過去履歴一覧（新しい順）
 */
export function getExerciseHistory(sessions, exerciseId) {
  const sortedDesc = [...sessions].sort(compareSessionsDesc);
  const history = [];
  for (const session of sortedDesc) {
    const entry = (session.entries || []).find((e) => e.exerciseId === exerciseId);
    if (!entry) continue;
    const validSets = (entry.sets || []).filter(isValidRecordedSet);
    if (validSets.length === 0 && !(entry.note && entry.note.trim())) continue;
    let best1RM = null;
    let maxWeight = null;
    for (const set of validSets) {
      const e1rm = calculateEstimated1RM(set.weightKg, set.reps);
      if (e1rm !== null && (best1RM === null || e1rm > best1RM)) best1RM = e1rm;
      if (set.weightKg !== null && Number(set.weightKg) > 0) {
        const w = Number(set.weightKg);
        if (maxWeight === null || w > maxWeight) maxWeight = w;
      }
    }
    history.push({
      sessionId: session.id,
      date: session.date,
      label: session.label || "",
      note: entry.note || "",
      sets: validSets.map(sanitizeSet),
      best1RM: best1RM !== null ? round1(best1RM) : null,
      maxWeight,
    });
  }
  return history;
}

/**
 * 部位ごとの最終トレーニング日を算出
 */
export function getBodyPartLastTrainedMap(sessions, exercises) {
  const exMap = new Map(exercises.map((e) => [e.id, e]));
  const lastDateByPart = new Map();
  const sortedDesc = [...sessions].sort(compareSessionsDesc);

  for (const session of sortedDesc) {
    for (const entry of session.entries || []) {
      const hasValid = (entry.sets || []).some(isValidRecordedSet);
      if (!hasValid) continue;
      const ex = exMap.get(entry.exerciseId);
      if (!ex) continue;
      const part = ex.bodyPart || "その他";
      if (!lastDateByPart.has(part)) {
        lastDateByPart.set(part, session.date);
      }
    }
  }
  return lastDateByPart;
}

/**
 * 種目リストを部位ごとにグルーピング
 */
export function groupExercisesByBodyPart(exercises, { includeArchived = false } = {}) {
  const filtered = exercises
    .filter((ex) => includeArchived || !ex.archived)
    .sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name, "ja"));

  const groupsMap = new Map();
  for (const ex of filtered) {
    const part = ex.bodyPart || "その他";
    if (!groupsMap.has(part)) groupsMap.set(part, []);
    groupsMap.get(part).push(ex);
  }

  const orderedParts = [];
  for (const defaultPart of DEFAULT_BODY_PARTS) {
    if (groupsMap.has(defaultPart)) orderedParts.push(defaultPart);
  }
  for (const part of groupsMap.keys()) {
    if (!orderedParts.includes(part)) orderedParts.push(part);
  }

  return orderedParts.map((bodyPart) => ({
    bodyPart,
    exercises: groupsMap.get(bodyPart),
  }));
}

export function getAllBodyParts(exercises) {
  const set = new Set(DEFAULT_BODY_PARTS);
  for (const ex of exercises) {
    if (ex.bodyPart && ex.bodyPart.trim()) set.add(ex.bodyPart.trim());
  }
  return Array.from(set);
}

/**
 * 新規セット追加時の初期値（直前セット優先、1セット目は前回セッション1セット目）
 */
export function getSuggestedNextSet(currentSets, prevRecord, isBodyweight) {
  const list = Array.isArray(currentSets) ? currentSets : [];
  if (list.length > 0) {
    const last = list[list.length - 1];
    const hasLastVal =
      (last.weightKg !== null && last.weightKg !== undefined && last.weightKg !== "") ||
      (last.reps !== null && last.reps !== undefined && last.reps !== "");
    if (hasLastVal) {
      return {
        weightKg: last.weightKg ?? null,
        reps: last.reps ?? null,
      };
    }
  }
  if (prevRecord && Array.isArray(prevRecord.sets) && prevRecord.sets.length > 0) {
    const refIdx = Math.min(list.length, prevRecord.sets.length - 1);
    const prevSet = prevRecord.sets[refIdx];
    return {
      weightKg: prevSet.weightKg ?? null,
      reps: prevSet.reps ?? null,
    };
  }
  return {
    weightKg: isBodyweight ? null : null,
    reps: null,
  };
}

/**
 * カレンダーグリッド生成（日曜始まり）
 */
export function getMonthCalendarGrid(year, monthIndex0) {
  const firstDay = new Date(year, monthIndex0, 1);
  const lastDay = new Date(year, monthIndex0 + 1, 0);
  const startWeekday = firstDay.getDay();
  const totalDays = lastDay.getDate();

  const cells = [];
  // 前月分
  const prevMonthLast = new Date(year, monthIndex0, 0).getDate();
  for (let i = startWeekday - 1; i >= 0; i -= 1) {
    const d = new Date(year, monthIndex0 - 1, prevMonthLast - i);
    cells.push({
      dateISO: todayISO(d),
      day: d.getDate(),
      inCurrentMonth: false,
    });
  }
  // 当月分
  for (let day = 1; day <= totalDays; day += 1) {
    const d = new Date(year, monthIndex0, day);
    cells.push({
      dateISO: todayISO(d),
      day,
      inCurrentMonth: true,
    });
  }
  // 翌月分（7の倍数まで埋める）
  let nextDay = 1;
  while (cells.length % 7 !== 0) {
    const d = new Date(year, monthIndex0 + 1, nextDay);
    cells.push({
      dateISO: todayISO(d),
      day: d.getDate(),
      inCurrentMonth: false,
    });
    nextDay += 1;
  }
  return cells;
}

export function getCalendarStats(sessions, year, monthIndex0) {
  const recordedDates = new Set();
  const monthPrefix = `${year}-${String(monthIndex0 + 1).padStart(2, "0")}-`;
  let monthlyDays = 0;

  for (const session of sessions) {
    if (!sessionHasRecordedData(session)) continue;
    recordedDates.add(session.date);
  }
  for (const d of recordedDates) {
    if (d.startsWith(monthPrefix)) monthlyDays += 1;
  }

  return {
    recordedDates,
    monthlyDays,
    totalDays: recordedDates.size,
  };
}
