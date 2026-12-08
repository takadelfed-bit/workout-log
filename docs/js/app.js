/**
 * app.js
 * 筋トレ記録 PWA メインコントローラー
 * 画面遷移・片手操作UX・自動保存・モーダル・Service Worker登録を管理する。
 */

import {
  calculateEstimated1RM,
  compareSessionsDesc,
  formatDateSlash,
  formatDateTimeShort,
  formatDateWithWeekday,
  formatNumber1,
  formatRelativeDays,
  formatWeightCompact,
  generateId,
  getAllBodyParts,
  getBodyPartLastTrainedMap,
  getCalendarStats,
  getExerciseAllTimeBest,
  getExerciseHistory,
  getMonthCalendarGrid,
  getPreviousExerciseRecord,
  getSessionDisplayTitle,
  getSessionSummary,
  getSessionsForDate,
  getSuggestedNextSet,
  groupExercisesByBodyPart,
  isValidRecordedSet,
  nowISO,
  round1,
  sanitizeExercise,
  sanitizeSession,
  sanitizeSet,
  sessionHasRecordedData,
  todayISO,
} from "./domain.js";
import {
  deleteExerciseRecord,
  deleteFeedbackNoteRecord,
  deleteSessionRecord,
  loadAllData,
  mergeImportedData,
  replaceAllData,
  saveExercise,
  saveExercisesBulk,
  saveFeedbackNote,
  saveSession,
  setMetaValue,
} from "./db.js";
import {
  buildExportFilename,
  copyTextToClipboard,
  downloadTextFile,
  parseImportCsv,
  parseImportJson,
  serializeExportCsv,
  serializeExportJson,
  shareTextFile,
} from "./io.js";

// ============================================================================
// App State
// ============================================================================

const todayDate = new Date();

const state = {
  exercises: [],
  sessions: [],
  feedbackNotes: [],
  meta: {},

  // Routing: "home" | "session" | "pickExercise" | "entry" | "exercises" | "feedback" | "data"
  view: "home",
  calendarYear: todayDate.getFullYear(),
  calendarMonth: todayDate.getMonth(), // 0-indexed

  activeDate: todayISO(),
  activeSessionId: null,
  activeEntryId: null,
  forceWeightInputForEntryId: null,

  // UI transient states
  pickSearch: "",
  expandedParts: new Set(),
  showArchivedExercises: false,
  feedbackFilter: "open", // "open" | "all"
  pendingImport: null, // { kind: "json" | "csv", parsed, mode: "merge" | "replace" }
};

const pendingSaveTimers = new Map();
const pendingSaveFns = new Map();

const $header = document.getElementById("app-header");
const $main = document.getElementById("app-main");
const $tabbar = document.getElementById("app-tabbar");
const $modalRoot = document.getElementById("modal-root");
const $toastRoot = document.getElementById("toast-root");

// ============================================================================
// Utilities
// ============================================================================

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(message, durationMs = 2400) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  $toastRoot.innerHTML = "";
  $toastRoot.appendChild(el);
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    if (el.parentNode) el.remove();
  }, durationMs);
}

function scheduleSave(key, fn, delayMs = 240) {
  if (pendingSaveTimers.has(key)) {
    clearTimeout(pendingSaveTimers.get(key));
  }
  pendingSaveFns.set(key, fn);
  const timer = setTimeout(async () => {
    pendingSaveTimers.delete(key);
    const run = pendingSaveFns.get(key);
    pendingSaveFns.delete(key);
    if (run) await run();
  }, delayMs);
  pendingSaveTimers.set(key, timer);
}

async function flushPendingSaves() {
  const tasks = [];
  for (const [key, timer] of pendingSaveTimers.entries()) {
    clearTimeout(timer);
    pendingSaveTimers.delete(key);
    const fn = pendingSaveFns.get(key);
    pendingSaveFns.delete(key);
    if (fn) tasks.push(fn());
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

function getExerciseById(id) {
  return state.exercises.find((e) => e.id === id) || null;
}

function getSessionById(id) {
  return state.sessions.find((s) => s.id === id) || null;
}

function getActiveSession() {
  return getSessionById(state.activeSessionId);
}

function getActiveEntry() {
  const session = getActiveSession();
  if (!session) return null;
  return session.entries.find((e) => e.id === state.activeEntryId) || null;
}

async function reloadFromDb() {
  const loaded = await loadAllData();
  state.exercises = loaded.exercises;
  state.sessions = loaded.sessions;
  state.feedbackNotes = loaded.feedbackNotes;
  state.meta = loaded.meta;
}

async function persistSessionNow(session) {
  const saved = await saveSession(session);
  const idx = state.sessions.findIndex((s) => s.id === saved.id);
  if (idx >= 0) {
    state.sessions[idx] = saved;
  } else {
    state.sessions.push(saved);
  }
  return saved;
}

async function persistExerciseNow(exercise) {
  const saved = await saveExercise(exercise);
  const idx = state.exercises.findIndex((e) => e.id === saved.id);
  if (idx >= 0) {
    state.exercises[idx] = saved;
  } else {
    state.exercises.push(saved);
  }
  state.exercises.sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name, "ja"));
  return saved;
}

async function navigate(nextView, opts = {}) {
  await flushPendingSaves();
  if (opts.date) state.activeDate = opts.date;
  if ("sessionId" in opts) state.activeSessionId = opts.sessionId;
  if ("entryId" in opts) state.activeEntryId = opts.entryId;
  if (nextView !== "entry") {
    state.forceWeightInputForEntryId = null;
  }
  state.view = nextView;
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
}

async function openDateSession(isoDate, { forceNew = false } = {}) {
  await flushPendingSaves();
  const existing = getSessionsForDate(state.sessions, isoDate);
  if (!forceNew && existing.length > 0) {
    const latest = existing[existing.length - 1];
    await navigate("session", { date: isoDate, sessionId: latest.id, entryId: null });
    return;
  }
  const now = nowISO();
  const newSession = sanitizeSession({
    id: generateId("ses"),
    date: isoDate,
    label: "",
    note: "",
    entries: [],
    createdAt: now,
    updatedAt: now,
  });
  await persistSessionNow(newSession);
  await navigate("session", { date: isoDate, sessionId: newSession.id, entryId: null });
}

// ============================================================================
// SVG Icons
// ============================================================================

const ICONS = {
  home: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/></svg>`,
  list: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 14h8M8 18h5"/></svg>`,
  memo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  data: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  back: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
  trash: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`,
  copy: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
};

// ============================================================================
// Modal Helpers
// ============================================================================

function openModal({ title, bodyHtml, onMount }) {
  $modalRoot.innerHTML = `
    <div class="modal-sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="modal-header">
        <h2 class="modal-title">${escapeHtml(title)}</h2>
        <button type="button" class="modal-close" data-action="close-modal" aria-label="閉じる">×</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
    </div>
  `;
  $modalRoot.classList.remove("hidden");
  $modalRoot.setAttribute("aria-hidden", "false");

  const closeBtn = $modalRoot.querySelector('[data-action="close-modal"]');
  if (closeBtn) closeBtn.addEventListener("click", closeModal);
  $modalRoot.onclick = (e) => {
    if (e.target === $modalRoot) closeModal();
  };

  if (onMount) onMount($modalRoot);
}

function closeModal() {
  $modalRoot.classList.add("hidden");
  $modalRoot.setAttribute("aria-hidden", "true");
  $modalRoot.innerHTML = "";
}

// ============================================================================
// Render Root
// ============================================================================

function render() {
  renderHeader();
  renderMain();
  renderTabbar();
}

function renderHeader() {
  if (state.view === "home") {
    $header.innerHTML = `
      <div class="header-bar">
        <div class="header-left"></div>
        <div class="header-center"><h1 class="header-title">筋トレ記録</h1></div>
        <div class="header-right">
          <button type="button" class="header-btn header-btn-outline" data-action="quick-export-json">JSON出力</button>
        </div>
      </div>
    `;
    return;
  }

  if (state.view === "session") {
    const session = getActiveSession();
    const dateText = session ? formatDateSlash(session.date) : formatDateSlash(state.activeDate);
    $header.innerHTML = `
      <div class="header-bar">
        <div class="header-left">
          <button type="button" class="header-btn" data-action="go-home">${ICONS.back}ホーム</button>
        </div>
        <div class="header-center">
          <button type="button" class="header-btn" data-action="open-session-settings" style="padding:4px 8px;">
            <span class="header-title">${escapeHtml(dateText)}</span>
          </button>
        </div>
        <div class="header-right">
          <button type="button" class="header-btn header-btn-outline" data-action="open-session-settings">編集</button>
        </div>
      </div>
    `;
    return;
  }

  if (state.view === "pickExercise") {
    const session = getActiveSession();
    const backLabel = session ? formatDateSlash(session.date) : "戻る";
    $header.innerHTML = `
      <div class="header-bar">
        <div class="header-left">
          <button type="button" class="header-btn" data-action="back-to-session">${ICONS.back}${escapeHtml(backLabel)}</button>
        </div>
        <div class="header-center"><h1 class="header-title">種目を選択</h1></div>
        <div class="header-right">
          <button type="button" class="header-btn header-btn-solid" data-action="open-new-exercise">＋追加</button>
        </div>
      </div>
    `;
    return;
  }

  if (state.view === "entry") {
    const entry = getActiveEntry();
    const ex = entry ? getExerciseById(entry.exerciseId) : null;
    const isWeightShown = shouldShowWeightInput(entry, ex);
    $header.innerHTML = `
      <div class="header-bar">
        <div class="header-left">
          <button type="button" class="header-btn" data-action="back-to-session">${ICONS.back}戻る</button>
        </div>
        <div class="header-center"><h1 class="header-title">${escapeHtml(ex ? ex.name : "種目")}</h1></div>
        <div class="header-right">
          <button type="button" class="header-btn ${isWeightShown ? "header-btn-outline" : "header-btn-solid"}" data-action="toggle-entry-weight-mode">
            ${isWeightShown ? "kg入力" : "自重のみ"}
          </button>
        </div>
      </div>
    `;
    return;
  }

  if (state.view === "exercises") {
    $header.innerHTML = `
      <div class="header-bar">
        <div class="header-left"></div>
        <div class="header-center"><h1 class="header-title">種目・履歴</h1></div>
        <div class="header-right">
          <button type="button" class="header-btn header-btn-solid" data-action="open-new-exercise">＋種目</button>
        </div>
      </div>
    `;
    return;
  }

  if (state.view === "feedback") {
    $header.innerHTML = `
      <div class="header-bar">
        <div class="header-left"></div>
        <div class="header-center"><h1 class="header-title">要望・不便メモ</h1></div>
        <div class="header-right"></div>
      </div>
    `;
    return;
  }

  if (state.view === "data") {
    $header.innerHTML = `
      <div class="header-bar">
        <div class="header-left"></div>
        <div class="header-center"><h1 class="header-title">データ入出力</h1></div>
        <div class="header-right"></div>
      </div>
    `;
  }
}

function renderTabbar() {
  const openFeedbackCount = state.feedbackNotes.filter((n) => n.status !== "done").length;
  const activeTab =
    state.view === "home" || state.view === "session" || state.view === "pickExercise" || state.view === "entry"
      ? "home"
      : state.view;

  $tabbar.innerHTML = `
    <button type="button" class="tab-btn ${activeTab === "home" ? "active" : ""}" data-tab="home">
      ${ICONS.home}<span>ホーム</span>
    </button>
    <button type="button" class="tab-btn ${activeTab === "exercises" ? "active" : ""}" data-tab="exercises">
      ${ICONS.list}<span>種目・履歴</span>
    </button>
    <button type="button" class="tab-btn ${activeTab === "feedback" ? "active" : ""}" data-tab="feedback">
      ${ICONS.memo}<span>要望メモ</span>
      ${openFeedbackCount > 0 ? `<span class="tab-badge">${openFeedbackCount}</span>` : ""}
    </button>
    <button type="button" class="tab-btn ${activeTab === "data" ? "active" : ""}" data-tab="data">
      ${ICONS.data}<span>データ</span>
    </button>
  `;
}

function renderMain() {
  switch (state.view) {
    case "home":
      renderHomeView();
      break;
    case "session":
      renderSessionView();
      break;
    case "pickExercise":
      renderPickExerciseView();
      break;
    case "entry":
      renderEntryView();
      break;
    case "exercises":
      renderExercisesTabView();
      break;
    case "feedback":
      renderFeedbackView();
      break;
    case "data":
      renderDataView();
      break;
    default:
      renderHomeView();
  }
}

// ============================================================================
// View 1: Home (Calendar + Quick Start + Recent Sessions)
// ============================================================================

function renderHomeView() {
  const year = state.calendarYear;
  const month = state.calendarMonth;
  const today = todayISO();
  const cells = getMonthCalendarGrid(year, month);
  const stats = getCalendarStats(state.sessions, year, month);

  // 同日のセッション数カウント
  const sessionCountByDate = new Map();
  for (const s of state.sessions) {
    if (!sessionHasRecordedData(s)) continue;
    sessionCountByDate.set(s.date, (sessionCountByDate.get(s.date) || 0) + 1);
  }

  const todaySessions = getSessionsForDate(state.sessions, today);
  const recentSessions = [...state.sessions]
    .filter((s) => sessionHasRecordedData(s) || s.entries.length > 0)
    .sort(compareSessionsDesc)
    .slice(0, 6);

  const exMap = new Map(state.exercises.map((e) => [e.id, e]));

  const cellsHtml = cells
    .map((cell) => {
      const isToday = cell.dateISO === today;
      const isRecorded = stats.recordedDates.has(cell.dateISO);
      const multiCount = sessionCountByDate.get(cell.dateISO) || 0;
      const cls = [
        "cal-cell",
        cell.inCurrentMonth ? "" : "outside",
        isRecorded ? "recorded" : "",
        isToday ? "today" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `
        <button type="button" class="${cls}" data-action="open-date" data-date="${cell.dateISO}" aria-label="${cell.dateISO}">
          <span class="cal-day-circle">${cell.day}</span>
          ${multiCount >= 2 ? `<span class="cal-multi-dot"><span></span><span></span></span>` : ""}
        </button>
      `;
    })
    .join("");

  const recentHtml =
    recentSessions.length === 0
      ? `<div class="empty-state">まだ記録がありません。<br/>上のボタンかカレンダーの日付をタップして記録を始めましょう。</div>`
      : recentSessions
          .map((session) => {
            const sameDay = getSessionsForDate(state.sessions, session.date);
            const idxInDay = sameDay.findIndex((s) => s.id === session.id);
            const showSessionBadge = sameDay.length > 1 || Boolean(session.label);
            const sessionTitle = getSessionDisplayTitle(session, idxInDay, sameDay.length);
            const summary = getSessionSummary(session);
            const exNames = session.entries
              .map((e) => exMap.get(e.exerciseId)?.name || "種目")
              .join(" / ");
            return `
              <button type="button" class="session-list-item" data-action="open-session" data-session-id="${escapeHtml(session.id)}">
                <div style="min-width:0; flex:1;">
                  <div class="session-item-date">
                    <span>${escapeHtml(formatDateWithWeekday(session.date))}</span>
                    ${showSessionBadge ? `<span class="pill pill-red">${escapeHtml(sessionTitle)}</span>` : ""}
                  </div>
                  <div class="session-item-exercises">${escapeHtml(exNames || "（種目未登録）")}</div>
                </div>
                <div class="session-item-meta">
                  <div>${summary.setCount}セット</div>
                  <div>${summary.totalVolumeKg > 0 ? `${summary.totalVolumeKg.toLocaleString()}kg` : `${summary.totalReps}回`}</div>
                </div>
              </button>
            `;
          })
          .join("");

  $main.innerHTML = `
    <section class="calendar-hero" aria-label="トレーニングカレンダー">
      <div class="calendar-nav">
        <div class="calendar-month-label">${year}年 ${month + 1}月</div>
        <div class="calendar-nav-btns">
          <button type="button" class="cal-nav-btn" data-action="cal-prev" aria-label="前月">◀</button>
          <button type="button" class="cal-nav-btn" data-action="cal-today">今月</button>
          <button type="button" class="cal-nav-btn" data-action="cal-next" aria-label="翌月">▶</button>
        </div>
      </div>
      <div class="calendar-weekdays">
        <span>SUN</span><span>MON</span><span>TUE</span><span>WED</span><span>THU</span><span>FRI</span><span>SAT</span>
      </div>
      <div class="calendar-grid">${cellsHtml}</div>
      <div class="calendar-stats">
        <div class="cal-stat-item">
          <span class="cal-stat-label">今月</span>
          <span class="cal-stat-value">${stats.monthlyDays}日</span>
        </div>
        <div class="cal-stat-item">
          <span class="cal-stat-label">累計</span>
          <span class="cal-stat-pill">${stats.totalDays} days</span>
        </div>
      </div>
    </section>

    <div class="home-actions">
      <button type="button" class="btn btn-primary" style="flex:1;" data-action="open-today">
        ${todaySessions.length > 0 ? "今日のトレーニングを開く" : "＋ 今日のトレーニングを記録"}
      </button>
      ${
        todaySessions.length > 0
          ? `<button type="button" class="btn btn-outline-red btn-sm" data-action="add-today-session">＋別セッション</button>`
          : ""
      }
    </div>

    <div class="section-title">
      <span>最近のトレーニング</span>
      <span style="font-weight:500; font-size:12px;">日付タップで過去も記録可</span>
    </div>
    <div class="page-pad" style="padding-top:0;">
      <div class="card">${recentHtml}</div>
    </div>
  `;
}

// ============================================================================
// View 2: Day Session Screen
// ============================================================================

function renderSessionView() {
  const session = getActiveSession();
  if (!session) {
    renderHomeView();
    return;
  }

  const sameDaySessions = getSessionsForDate(state.sessions, session.date);
  const summary = getSessionSummary(session);
  const exMap = new Map(state.exercises.map((e) => [e.id, e]));

  const switcherChipsHtml = sameDaySessions
    .map((s, idx) => {
      const title = getSessionDisplayTitle(s, idx, sameDaySessions.length);
      const isActive = s.id === session.id;
      return `
        <button type="button" class="session-tab-chip ${isActive ? "active" : ""}" data-action="switch-session" data-session-id="${escapeHtml(s.id)}">
          ${escapeHtml(title)}
        </button>
      `;
    })
    .join("");

  const cardsHtml =
    session.entries.length === 0
      ? `
        <div class="card">
          <div class="empty-state">
            このセッションにはまだ種目がありません。<br/>
            右下の緑の「＋」ボタンから種目を追加してください。
            <div style="margin-top:14px;">
              <button type="button" class="btn btn-green" data-action="open-pick-exercise">＋ 種目を追加する</button>
            </div>
          </div>
        </div>
      `
      : session.entries
          .map((entry, entryIdx) => {
            const ex = exMap.get(entry.exerciseId);
            const exName = ex ? ex.name : "削除された種目";
            const settingNote = ex?.settingNote?.trim() || "";
            const entryNote = entry.note?.trim() || "";
            const sets = Array.isArray(entry.sets) ? entry.sets : [];

            const rowsHtml =
              sets.length === 0
                ? `<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding:14px;">セット未入力（タップして入力）</td></tr>`
                : sets
                    .map((set, setIdx) => {
                      const hasWeight =
                        set.weightKg !== null && set.weightKg !== undefined && set.weightKg !== "";
                      const weightDisp = hasWeight ? `${formatWeightCompact(set.weightKg)} kg` : "自重";
                      const repsDisp =
                        set.reps !== null && set.reps !== undefined && set.reps !== ""
                          ? `${set.reps} 回`
                          : "-";
                      const rmVal = calculateEstimated1RM(set.weightKg, set.reps);
                      const rmDisp = rmVal !== null ? `${formatNumber1(round1(rmVal))} kg` : "-";
                      return `
                        <tr data-action="open-entry" data-entry-id="${escapeHtml(entry.id)}">
                          <td class="set-num-cell">${setIdx + 1}</td>
                          <td class="set-weight-cell">${escapeHtml(weightDisp)}</td>
                          <td class="set-reps-cell">${escapeHtml(repsDisp)}</td>
                          <td class="set-rm-cell">${escapeHtml(rmDisp)}</td>
                          <td class="set-del-cell">
                            <button type="button" class="set-row-del" data-action="delete-set-from-card" data-entry-id="${escapeHtml(entry.id)}" data-set-index="${setIdx}" aria-label="セットを削除">${ICONS.trash}</button>
                          </td>
                        </tr>
                      `;
                    })
                    .join("");

            return `
              <article class="exercise-card">
                <div class="exercise-card-header">
                  <button type="button" class="exercise-card-title-btn" data-action="open-entry" data-entry-id="${escapeHtml(entry.id)}">
                    <span class="exercise-card-title-text">${escapeHtml(exName)}</span>
                    ${ex?.isBodyweight ? `<span class="pill" style="background:rgba(255,255,255,0.22); color:#fff;">自重</span>` : ""}
                  </button>
                  <div class="exercise-card-controls">
                    <button type="button" class="icon-btn-light" data-action="move-entry-up" data-entry-idx="${entryIdx}" ${entryIdx === 0 ? "disabled style='opacity:0.35;'" : ""} aria-label="上へ">▲</button>
                    <button type="button" class="icon-btn-light" data-action="move-entry-down" data-entry-idx="${entryIdx}" ${entryIdx === session.entries.length - 1 ? "disabled style='opacity:0.35;'" : ""} aria-label="下へ">▼</button>
                  </div>
                </div>
                ${settingNote ? `<div class="exercise-card-subnote"><span>⚙️</span><span>${escapeHtml(settingNote)}</span></div>` : ""}
                ${entryNote ? `<div class="exercise-card-subnote"><span>📝</span><span>${escapeHtml(entryNote)}</span></div>` : ""}
                <table class="set-table">
                  <thead>
                    <tr>
                      <th>セット</th>
                      <th>重さ</th>
                      <th>回数</th>
                      <th>1RM</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>${rowsHtml}</tbody>
                </table>
                <div class="exercise-card-footer">
                  <button type="button" class="card-add-circle" data-action="open-entry" data-entry-id="${escapeHtml(entry.id)}">
                    ＋ セット入力・メモ編集
                  </button>
                </div>
              </article>
            `;
          })
          .join("");

  $main.innerHTML = `
    <div class="session-summary-bar">
      <div class="summary-box">
        <div class="summary-box-label">合計種目数</div>
        <div class="summary-box-val">${summary.exerciseCount}</div>
      </div>
      <div class="summary-box">
        <div class="summary-box-label">合計セット数</div>
        <div class="summary-box-val">${summary.setCount}</div>
      </div>
      <div class="summary-box">
        <div class="summary-box-label">合計レップ数</div>
        <div class="summary-box-val">${summary.totalReps}</div>
      </div>
      <div class="summary-box">
        <div class="summary-box-label">合計負荷量</div>
        <div class="summary-box-val">${summary.totalVolumeKg.toLocaleString()}</div>
      </div>
    </div>

    <div class="session-switcher" aria-label="同日のセッション切替">
      ${switcherChipsHtml}
      <button type="button" class="session-tab-add" data-action="add-same-day-session">＋ 同日に別セッション</button>
    </div>

    <div class="page-pad">
      <div class="card">
        <div class="card-body" style="padding:10px 12px;">
          <div class="note-box-label">
            <span>📝 セッション全体メモ</span>
            <span style="color:var(--text-muted); font-weight:500;">自動保存</span>
          </div>
          <textarea
            id="session-note-input"
            class="note-input"
            rows="2"
            placeholder="体調・睡眠・ジム混雑・全体の気づきなど"
          >${escapeHtml(session.note || "")}</textarea>
        </div>
      </div>

      ${cardsHtml}
    </div>

    <button type="button" class="fab" data-action="open-pick-exercise" aria-label="種目を追加">＋</button>
  `;

  const noteEl = document.getElementById("session-note-input");
  if (noteEl) {
    noteEl.addEventListener("input", () => {
      session.note = noteEl.value;
      scheduleSave(`session:${session.id}`, () => persistSessionNow(session));
    });
  }
}

// ============================================================================
// View 3: Pick Exercise Screen (Body Part Cards)
// ============================================================================

function renderPickExerciseView() {
  const session = getActiveSession();
  const existingIds = new Set((session?.entries || []).map((e) => e.exerciseId));
  const lastByPart = getBodyPartLastTrainedMap(state.sessions, state.exercises);
  const query = state.pickSearch.trim().toLowerCase();

  const groups = groupExercisesByBodyPart(state.exercises, { includeArchived: false });
  const cardsHtml = groups
    .map((group) => {
      const matched = query
        ? group.exercises.filter(
            (ex) =>
              ex.name.toLowerCase().includes(query) ||
              ex.bodyPart.toLowerCase().includes(query) ||
              (ex.settingNote && ex.settingNote.toLowerCase().includes(query))
          )
        : group.exercises;
      if (query && matched.length === 0) return "";

      const isExpanded = Boolean(query) || state.expandedParts.has(group.bodyPart);
      const visible = isExpanded ? matched : matched.slice(0, 4);
      const hasMore = !query && matched.length > 4;
      const lastDate = lastByPart.get(group.bodyPart);
      const relativeText = formatRelativeDays(lastDate, session?.date || todayISO());

      const rowsHtml = visible
        .map((ex) => {
          const added = existingIds.has(ex.id);
          return `
            <div class="part-exercise-row">
              <button type="button" class="part-exercise-main" data-action="select-exercise" data-exercise-id="${escapeHtml(ex.id)}">
                <div class="part-exercise-name">
                  <span>${escapeHtml(ex.name)}</span>
                  ${ex.isBodyweight ? `<span class="pill pill-gray">自重</span>` : ""}
                  ${added ? `<span class="pill pill-green">今日追加済</span>` : ""}
                </div>
                ${ex.settingNote ? `<div class="part-exercise-meta">⚙️ ${escapeHtml(ex.settingNote)}</div>` : ""}
              </button>
            </div>
          `;
        })
        .join("");

      return `
        <section class="part-card">
          <div class="part-card-header">
            <span>${escapeHtml(group.bodyPart)}</span>
            <span class="part-card-sub">${escapeHtml(relativeText)}</span>
          </div>
          ${rowsHtml}
          <div class="part-card-footer">
            <button type="button" class="part-footer-btn" data-action="open-new-exercise" data-body-part="${escapeHtml(group.bodyPart)}">＋ 種目を追加</button>
            ${
              hasMore
                ? `<button type="button" class="part-footer-btn" data-action="toggle-part-expand" data-body-part="${escapeHtml(group.bodyPart)}">${
                    isExpanded ? "閉じる" : `すべて表示 (${matched.length})`
                  }</button>`
                : `<span></span>`
            }
          </div>
        </section>
      `;
    })
    .filter(Boolean)
    .join("");

  $main.innerHTML = `
    <div class="page-pad">
      <div class="search-bar-wrap">
        <input
          id="pick-search-input"
          type="search"
          class="search-input"
          placeholder="種目名・部位で絞り込み..."
          value="${escapeHtml(state.pickSearch)}"
        />
      </div>
      ${cardsHtml || `<div class="empty-state">該当する種目がありません。右上の「＋追加」から新しく登録できます。</div>`}
    </div>
  `;

  const searchEl = document.getElementById("pick-search-input");
  if (searchEl) {
    searchEl.addEventListener("input", () => {
      state.pickSearch = searchEl.value;
      renderPickExerciseView();
      const refocused = document.getElementById("pick-search-input");
      if (refocused) {
        refocused.focus();
        refocused.setSelectionRange(refocused.value.length, refocused.value.length);
      }
    });
  }
}

// ============================================================================
// View 4: Set Input Screen (Main Gym Workflow)
// ============================================================================

function shouldShowWeightInput(entry, exercise) {
  if (!exercise) return true;
  if (state.forceWeightInputForEntryId === entry?.id) return true;
  if (!exercise.isBodyweight) return true;
  // 自重種目でもすでに重量が入っているセットがあれば重量欄を表示
  if (entry && Array.isArray(entry.sets)) {
    const hasAnyWeight = entry.sets.some(
      (s) => s.weightKg !== null && s.weightKg !== undefined && s.weightKg !== ""
    );
    if (hasAnyWeight) return true;
  }
  return false;
}

function buildBestSummaryText(best, exercise) {
  if (!best || best.totalSets === 0) {
    return { main: "通算ベスト: まだ記録がありません", sub: "最初のセットを記録しましょう" };
  }
  const parts = [];
  if (best.maxWeightKg !== null) {
    parts.push(`最大重量 ${formatWeightCompact(best.maxWeightKg)}kg`);
  }
  if (best.maxEstimated1RM !== null) {
    parts.push(`最大1RM ${formatNumber1(best.maxEstimated1RM)}kg`);
  }
  if (exercise?.isBodyweight && best.maxBodyweightReps !== null) {
    parts.push(`自重最大 ${best.maxBodyweightReps}回`);
  } else if (parts.length === 0 && best.maxRepsAny !== null) {
    parts.push(`最大 ${best.maxRepsAny}回`);
  }
  return {
    main: parts.join(" / "),
    sub: `累計 ${best.totalSessions}回実施・${best.totalSets}セット`,
  };
}

function renderEntryView() {
  const session = getActiveSession();
  const entry = getActiveEntry();
  if (!session || !entry) {
    renderSessionView();
    return;
  }
  const ex = getExerciseById(entry.exerciseId);
  const showWeight = shouldShowWeightInput(entry, ex);
  const prevRecord = getPreviousExerciseRecord(state.sessions, entry.exerciseId, session);
  const best = getExerciseAllTimeBest(state.sessions, entry.exerciseId);
  const bestCopy = buildBestSummaryText(best, ex);

  const prevSetsHtml = prevRecord
    ? prevRecord.sets
        .map((s, idx) => {
          const w = s.weightKg !== null && s.weightKg !== undefined ? `${formatWeightCompact(s.weightKg)}kg` : "自重";
          return `<div>${idx + 1}. ${escapeHtml(w)} × ${escapeHtml(s.reps)}回</div>`;
        })
        .join("")
    : `<div style="color:#4b5563;">前回の記録はまだありません</div>`;

  const setRowsHtml = entry.sets
    .map((set, idx) => {
      const weightVal =
        set.weightKg !== null && set.weightKg !== undefined ? String(set.weightKg) : "";
      const repsVal = set.reps !== null && set.reps !== undefined ? String(set.reps) : "";
      const rm = calculateEstimated1RM(set.weightKg, set.reps);
      const rmText = rm !== null ? `${formatNumber1(round1(rm))}kg` : "-";

      return `
        <div class="set-editor-row" data-set-row="${idx}">
          <div class="set-editor-main">
            <div class="set-row-index">${idx + 1}</div>
            <div>
              ${
                showWeight
                  ? `
                    <div class="num-field-wrap">
                      <input
                        type="text"
                        inputmode="decimal"
                        class="num-input"
                        data-set-field="weightKg"
                        data-set-index="${idx}"
                        value="${escapeHtml(weightVal)}"
                        placeholder="自重"
                        aria-label="セット${idx + 1}の重さkg"
                      />
                      ${
                        weightVal !== ""
                          ? `<button type="button" class="field-clear-btn" data-action="clear-set-field" data-set-index="${idx}" data-field="weightKg" aria-label="重さをクリア">×</button>`
                          : `<span class="num-unit">kg</span>`
                      }
                    </div>
                  `
                  : `<button type="button" class="bw-pill-btn" data-action="toggle-entry-weight-mode">自重 (＋加重)</button>`
              }
            </div>
            <div>
              <div class="num-field-wrap">
                <input
                  type="text"
                  inputmode="numeric"
                  class="num-input"
                  data-set-field="reps"
                  data-set-index="${idx}"
                  value="${escapeHtml(repsVal)}"
                  placeholder="0"
                  aria-label="セット${idx + 1}の回数"
                />
                ${
                  repsVal !== ""
                    ? `<button type="button" class="field-clear-btn" data-action="clear-set-field" data-set-index="${idx}" data-field="reps" aria-label="回数をクリア">×</button>`
                    : `<span class="num-unit">回</span>`
                }
              </div>
            </div>
            <div class="set-row-rm" data-set-rm="${idx}">${escapeHtml(rmText)}</div>
            <button type="button" class="set-row-del" data-action="delete-set-in-entry" data-set-index="${idx}" aria-label="セット${idx + 1}を削除">×</button>
          </div>

          <div class="set-steppers">
            <div class="stepper-group">
              ${
                showWeight
                  ? `
                    <button type="button" class="step-chip" data-action="step-set" data-set-index="${idx}" data-field="weightKg" data-delta="-2.5">-2.5</button>
                    <button type="button" class="step-chip" data-action="step-set" data-set-index="${idx}" data-field="weightKg" data-delta="2.5">+2.5</button>
                  `
                  : `<span style="font-size:11px; color:var(--text-muted);">自重モード</span>`
              }
            </div>
            <div class="stepper-group">
              <button type="button" class="step-chip" data-action="step-set" data-set-index="${idx}" data-field="reps" data-delta="-1">-1回</button>
              <button type="button" class="step-chip" data-action="step-set" data-set-index="${idx}" data-field="reps" data-delta="1">+1回</button>
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  $main.innerHTML = `
    <div class="best-banner">
      <div class="best-banner-left">
        <span class="trophy-badge" aria-hidden="true">🏆</span>
        <div style="min-width:0;">
          <div id="entry-best-main" class="best-text-main">${escapeHtml(bestCopy.main)}</div>
          <div id="entry-best-sub" class="best-text-sub">${escapeHtml(bestCopy.sub)}</div>
        </div>
      </div>
      <button type="button" class="history-link-btn" data-action="open-exercise-history" data-exercise-id="${escapeHtml(entry.exerciseId)}">履歴 ▸</button>
    </div>

    <div class="last-record-box">
      <div class="last-record-head">
        <div class="last-record-title">
          ${prevRecord ? `Last Record : ${escapeHtml(formatDateSlash(prevRecord.date))}` : "Last Record : なし"}
        </div>
        ${
          prevRecord
            ? `<button type="button" class="copy-prev-btn" data-action="copy-prev-record">${ICONS.copy}前回をコピー</button>`
            : ""
        }
      </div>
      <div class="last-record-sets">${prevSetsHtml}</div>
      ${prevRecord?.note ? `<div class="last-record-note">📝 前回メモ: ${escapeHtml(prevRecord.note)}</div>` : ""}
    </div>

    ${
      ex
        ? `
          <div class="note-box">
            <div class="note-box-label">
              <span>⚙️ 設定メモ（種目共通・次回も表示）</span>
              <span style="color:var(--text-muted); font-weight:500;">自動保存</span>
            </div>
            <input
              id="exercise-setting-note-input"
              type="text"
              class="note-input"
              style="min-height:38px;"
              value="${escapeHtml(ex.settingNote || "")}"
              placeholder="例：椅子高さ4 / グリップ狭め / ラック5番"
            />
          </div>
        `
        : ""
    }

    <div class="set-editor-header">
      <div style="text-align:center;">#</div>
      <div>${showWeight ? "重さ (kg)" : "負荷"}</div>
      <div>回数</div>
      <div style="text-align:right;">推定1RM</div>
      <div></div>
    </div>

    <div id="set-rows-container">${setRowsHtml}</div>

    <div class="add-set-bar">
      <button type="button" class="btn btn-green btn-block" data-action="add-set-row">
        ＋ セットを追加（前回の値を初期入力）
      </button>
    </div>

    <div class="note-box" style="margin-top:8px;">
      <div class="note-box-label">
        <span>📝 この種目のメモ（痛み・フォームの気づき）</span>
        <span style="color:var(--text-muted); font-weight:500;">自動保存</span>
      </div>
      <textarea
        id="entry-note-input"
        class="note-input"
        rows="2"
        placeholder="例：右肩に軽い張り、ボトムで1秒止め意識"
      >${escapeHtml(entry.note || "")}</textarea>
    </div>

    <div class="page-pad" style="padding-bottom:16px;">
      <button type="button" class="btn btn-danger-soft btn-sm btn-block" data-action="remove-entry-from-session">
        この種目を今日のセッションから削除
      </button>
    </div>
  `;

  // Bind direct input handlers without full re-render to preserve mobile focus
  const settingNoteEl = document.getElementById("exercise-setting-note-input");
  if (settingNoteEl && ex) {
    settingNoteEl.addEventListener("input", () => {
      ex.settingNote = settingNoteEl.value;
      scheduleSave(`exercise:${ex.id}`, () => persistExerciseNow(ex));
    });
  }

  const entryNoteEl = document.getElementById("entry-note-input");
  if (entryNoteEl) {
    entryNoteEl.addEventListener("input", () => {
      entry.note = entryNoteEl.value;
      scheduleSave(`session:${session.id}`, () => persistSessionNow(session));
    });
  }

  $main.querySelectorAll("[data-set-field]").forEach((inputEl) => {
    inputEl.addEventListener("input", () => {
      const idx = Number(inputEl.dataset.setIndex);
      const field = inputEl.dataset.setField;
      const set = entry.sets[idx];
      if (!set) return;

      // 全角数字を半角へ正規化
      const normalized = inputEl.value
        .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        .replace(/．/g, ".");
      if (normalized !== inputEl.value) {
        inputEl.value = normalized;
      }

      if (field === "weightKg") {
        if (normalized.trim() === "") {
          set.weightKg = null;
        } else {
          const parsed = Number(normalized);
          if (Number.isFinite(parsed) && parsed >= 0) {
            set.weightKg = Math.round(parsed * 100) / 100;
          }
        }
      } else if (field === "reps") {
        if (normalized.trim() === "") {
          set.reps = null;
        } else {
          const parsed = Math.round(Number(normalized));
          if (Number.isFinite(parsed) && parsed >= 0) {
            set.reps = parsed;
          }
        }
      }

      updateEntryDerivedDisplays(idx, entry, ex);
      scheduleSave(`session:${session.id}`, () => persistSessionNow(session));
    });
  });
}

function updateEntryDerivedDisplays(setIdx, entry, exercise) {
  const set = entry.sets[setIdx];
  const rmEl = $main.querySelector(`[data-set-rm="${setIdx}"]`);
  if (rmEl && set) {
    const rm = calculateEstimated1RM(set.weightKg, set.reps);
    rmEl.textContent = rm !== null ? `${formatNumber1(round1(rm))}kg` : "-";
  }
  const best = getExerciseAllTimeBest(state.sessions, entry.exerciseId);
  const bestCopy = buildBestSummaryText(best, exercise);
  const mainEl = document.getElementById("entry-best-main");
  const subEl = document.getElementById("entry-best-sub");
  if (mainEl) mainEl.textContent = bestCopy.main;
  if (subEl) subEl.textContent = bestCopy.sub;
}

// ============================================================================
// View 5: Exercises & History Tab
// ============================================================================

function renderExercisesTabView() {
  const groups = groupExercisesByBodyPart(state.exercises, {
    includeArchived: state.showArchivedExercises,
  });
  const lastByPart = getBodyPartLastTrainedMap(state.sessions, state.exercises);

  const groupsHtml = groups
    .map((group) => {
      const lastDate = lastByPart.get(group.bodyPart);
      const rowsHtml = group.exercises
        .map((ex) => {
          const best = getExerciseAllTimeBest(state.sessions, ex.id);
          const prev = getPreviousExerciseRecord(state.sessions, ex.id, null);
          const bestLine = [];
          if (best.maxWeightKg !== null) bestLine.push(`最大 ${formatWeightCompact(best.maxWeightKg)}kg`);
          if (best.maxEstimated1RM !== null) bestLine.push(`1RM ${formatNumber1(best.maxEstimated1RM)}kg`);
          if (ex.isBodyweight && best.maxBodyweightReps !== null) {
            bestLine.push(`自重 ${best.maxBodyweightReps}回`);
          }
          const metaSummary =
            bestLine.length > 0
              ? `${bestLine.join(" / ")}${prev ? ` ・前回 ${formatDateSlash(prev.date)}` : ""}`
              : "未記録";

          return `
            <div class="part-exercise-row">
              <button type="button" class="part-exercise-main" data-action="open-exercise-history" data-exercise-id="${escapeHtml(ex.id)}">
                <div class="part-exercise-name">
                  <span>${escapeHtml(ex.name)}</span>
                  ${ex.isBodyweight ? `<span class="pill pill-gray">自重</span>` : ""}
                  ${ex.archived ? `<span class="pill pill-red">非表示</span>` : ""}
                </div>
                <div class="part-exercise-meta">${escapeHtml(metaSummary)}</div>
                ${ex.settingNote ? `<div class="part-exercise-meta">⚙️ ${escapeHtml(ex.settingNote)}</div>` : ""}
              </button>
              <button type="button" class="btn btn-secondary btn-xs" data-action="open-edit-exercise" data-exercise-id="${escapeHtml(ex.id)}">編集</button>
            </div>
          `;
        })
        .join("");

      return `
        <section class="part-card">
          <div class="part-card-header">
            <span>${escapeHtml(group.bodyPart)} (${group.exercises.length})</span>
            <span class="part-card-sub">${escapeHtml(formatRelativeDays(lastDate))}</span>
          </div>
          ${rowsHtml}
        </section>
      `;
    })
    .join("");

  $main.innerHTML = `
    <div class="page-pad">
      <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px; gap:8px;">
        <span style="font-size:12px; color:var(--text-secondary);">種目をタップすると履歴と通算ベストが見られます</span>
        <label style="display:inline-flex; align-items:center; gap:5px; font-size:12px; font-weight:700; color:var(--text-secondary); flex-shrink:0;">
          <input type="checkbox" id="toggle-archived-exercises" ${state.showArchivedExercises ? "checked" : ""} />
          非表示も表示
        </label>
      </div>
      ${groupsHtml || `<div class="empty-state">種目がありません。右上の「＋種目」から追加してください。</div>`}
    </div>
  `;

  const toggleEl = document.getElementById("toggle-archived-exercises");
  if (toggleEl) {
    toggleEl.addEventListener("change", () => {
      state.showArchivedExercises = toggleEl.checked;
      renderExercisesTabView();
    });
  }
}

// ============================================================================
// View 6: Feedback Notes Tab (App Improvement Requests)
// ============================================================================

function renderFeedbackView() {
  const openCount = state.feedbackNotes.filter((n) => n.status !== "done").length;
  const allCount = state.feedbackNotes.length;
  const visible =
    state.feedbackFilter === "open"
      ? state.feedbackNotes.filter((n) => n.status !== "done")
      : state.feedbackNotes;

  const listHtml =
    visible.length === 0
      ? `<div class="empty-state">${
          state.feedbackFilter === "open"
            ? "未対応の要望メモはありません。"
            : "要望メモはまだありません。使っていて気づいた不便を一言残しておけます。"
        }</div>`
      : visible
          .map((note) => {
            const isDone = note.status === "done";
            return `
              <div class="feedback-item">
                <button type="button" class="feedback-check ${isDone ? "done" : ""}" data-action="toggle-feedback-status" data-note-id="${escapeHtml(note.id)}" aria-label="対応状態を切替">✓</button>
                <div style="flex:1; min-width:0;">
                  <div class="feedback-text ${isDone ? "done" : ""}">${escapeHtml(note.text)}</div>
                  <div class="feedback-date">${escapeHtml(formatDateTimeShort(note.createdAt))} ${isDone ? "・対応済" : ""}</div>
                </div>
                <button type="button" class="set-row-del" data-action="delete-feedback-note" data-note-id="${escapeHtml(note.id)}" aria-label="メモを削除">${ICONS.trash}</button>
              </div>
            `;
          })
          .join("");

  $main.innerHTML = `
    <div class="page-pad">
      <div class="card">
        <div class="card-body">
          <form id="feedback-form" class="feedback-form">
            <label for="feedback-input" class="form-label" style="margin-bottom:2px;">使ってて不便だったこと・追加してほしいこと</label>
            <textarea
              id="feedback-input"
              class="note-input"
              rows="2"
              placeholder="例：1.25kg刻みボタンも欲しい、よく使う種目を上に出したい"
            ></textarea>
            <button type="submit" class="btn btn-primary btn-block">要望メモを追加</button>
          </form>
        </div>
      </div>

      <div class="filter-chips">
        <button type="button" class="filter-chip ${state.feedbackFilter === "open" ? "active" : ""}" data-action="set-feedback-filter" data-filter="open">未対応 (${openCount})</button>
        <button type="button" class="filter-chip ${state.feedbackFilter === "all" ? "active" : ""}" data-action="set-feedback-filter" data-filter="all">すべて (${allCount})</button>
      </div>

      <div class="card">${listHtml}</div>

      <div class="info-callout">
        ここで書いたメモは JSON エクスポートの <code>feedbackNotes</code> に含まれます。あとで Antigravity に JSON ファイルを渡して「要望メモを実装して」と指示できます。
      </div>
    </div>
  `;

  const formEl = document.getElementById("feedback-form");
  if (formEl) {
    formEl.addEventListener("submit", async (e) => {
      e.preventDefault();
      const inputEl = document.getElementById("feedback-input");
      const text = inputEl.value.trim();
      if (!text) {
        showToast("メモを入力してください");
        return;
      }
      const now = nowISO();
      const saved = await saveFeedbackNote({
        id: generateId("fb"),
        text,
        status: "open",
        createdAt: now,
        updatedAt: now,
      });
      state.feedbackNotes.unshift(saved);
      showToast("要望メモを追加しました");
      render();
    });
  }
}

// ============================================================================
// View 7: Data Export / Import Tab
// ============================================================================

function renderDataView() {
  const totalSets = state.sessions.reduce(
    (sum, s) => sum + s.entries.reduce((eSum, e) => eSum + e.sets.filter(isValidRecordedSet).length, 0),
    0
  );
  const lastExportText = state.meta.lastExportedAt
    ? formatDateTimeShort(state.meta.lastExportedAt)
    : "まだエクスポートしていません";

  const previewHtml = state.pendingImport ? renderImportPreviewCard(state.pendingImport) : "";

  $main.innerHTML = `
    <div class="page-pad">
      <div class="card">
        <div class="card-body">
          <div style="font-size:14px; font-weight:800; margin-bottom:10px;">端末内の保存データ（IndexedDB）</div>
          <div class="stats-grid-4">
            <div class="stat-mini">
              <div class="stat-mini-num">${state.sessions.length}</div>
              <div class="stat-mini-label">セッション</div>
            </div>
            <div class="stat-mini">
              <div class="stat-mini-num">${totalSets}</div>
              <div class="stat-mini-label">総セット</div>
            </div>
            <div class="stat-mini">
              <div class="stat-mini-num">${state.exercises.filter((e) => !e.archived).length}</div>
              <div class="stat-mini-label">種目数</div>
            </div>
            <div class="stat-mini">
              <div class="stat-mini-num">${state.feedbackNotes.length}</div>
              <div class="stat-mini-label">要望メモ</div>
            </div>
          </div>
          <div style="margin-top:10px; font-size:12px; color:var(--text-secondary);">
            最終エクスポート: <strong>${escapeHtml(lastExportText)}</strong>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-body">
          <div style="font-size:15px; font-weight:800;">JSON エクスポート（Muse 読み取り・完全バックアップ）</div>
          <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">
            種目マスタ・設定メモ・全セッション/セット・要望メモの生データをすべて出力します。
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-sm" data-action="export-json-share">共有 / 保存</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-json-download">ダウンロード</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-json-copy">コピー</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-body">
          <div style="font-size:15px; font-weight:800;">CSV エクスポート（1行＝1セット）</div>
          <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">
            表計算ソフトや補助分析向けに UTF-8 (BOM付) で全セットを出力します。
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-outline-red btn-sm" data-action="export-csv-share">共有 / 保存</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-csv-download">ダウンロード</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-csv-copy">コピー</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-body">
          <div style="font-size:15px; font-weight:800;">インポート（JSON / CSV から復元・初期投入）</div>
          <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">
            JSON または CSV ファイルを選ぶと、反映前に件数プレビューを確認できます。
          </div>
          <div class="btn-row">
            <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
              JSON / CSV ファイルを選択
              <input id="import-file-input" type="file" accept=".json,.csv,application/json,text/csv" style="display:none;" />
            </label>
            <button type="button" class="btn btn-secondary btn-sm" data-action="open-paste-import">テキスト貼り付け</button>
          </div>
          ${previewHtml}
        </div>
      </div>

      <div class="info-callout">
        <strong>データ保存について</strong><br/>
        全データはこの端末（IndexedDB）のみに保存されます。iPhone Safari のデータ保護のため、Muse へ渡すタイミングで定期的に JSON を書き出しておくと安全です。JSON 構造は将来の Google ドライブ自動保存を見据えた形式になっています。
      </div>
    </div>
  `;

  const fileInput = document.getElementById("import-file-input");
  if (fileInput) {
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const text = await file.text();
      prepareImportPreview(text, file.name);
      fileInput.value = "";
    });
  }
}

function renderImportPreviewCard(pending) {
  const { kind, parsed, mode } = pending;
  const s = parsed.summary;
  const warnHtml =
    parsed.warnings.length > 0
      ? `<div style="margin-top:6px; color:#b45309; font-size:12px;">⚠ ${escapeHtml(parsed.warnings.join(" / "))}</div>`
      : "";

  return `
    <div style="margin-top:12px; padding:12px; border:1.5px solid var(--primary); border-radius:10px; background:#fffafa;">
      <div style="font-size:13px; font-weight:800; color:var(--primary);">
        インポート確認（${kind.toUpperCase()}）
      </div>
      <div style="font-size:13px; margin-top:6px;">
        セッション: <strong>${s.sessionCount}件</strong> ／ セット: <strong>${s.setCount}件</strong>
        ${kind === "json" ? ` ／ 種目: <strong>${s.exerciseCount}件</strong> ／ 要望メモ: <strong>${s.feedbackCount}件</strong>` : ` ／ 新規追加種目: <strong>${s.newExerciseCount}件</strong>`}
      </div>
      ${warnHtml}
      <div style="margin-top:10px; display:flex; flex-direction:column; gap:6px; font-size:13px;">
        <label class="checkbox-row" style="padding:7px 10px;">
          <input type="radio" name="import-mode" value="merge" ${mode === "merge" ? "checked" : ""} data-action="change-import-mode" />
          <span>マージ（既存データを残して追記・更新）</span>
        </label>
        ${
          kind === "json"
            ? `
              <label class="checkbox-row" style="padding:7px 10px;">
                <input type="radio" name="import-mode" value="replace" ${mode === "replace" ? "checked" : ""} data-action="change-import-mode" />
                <span>完全復元（現在の端末データを置き換え）</span>
              </label>
            `
            : ""
        }
      </div>
      <div class="btn-row">
        <button type="button" class="btn btn-primary btn-sm" data-action="confirm-import">この内容で取り込む</button>
        <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-import">キャンセル</button>
      </div>
    </div>
  `;
}

function prepareImportPreview(text, filename = "") {
  const trimmed = text.trim();
  const isJson = filename.toLowerCase().endsWith(".json") || trimmed.startsWith("{");
  try {
    if (isJson) {
      const parsed = parseImportJson(trimmed);
      state.pendingImport = { kind: "json", parsed, mode: "merge" };
    } else {
      const parsed = parseImportCsv(trimmed, state.exercises);
      state.pendingImport = { kind: "csv", parsed, mode: "merge" };
    }
    render();
  } catch (err) {
    showToast(err.message || "ファイルの読み込みに失敗しました", 3500);
  }
}

// ============================================================================
// Modals: Exercise Create/Edit, History, Session Settings, Paste Import
// ============================================================================

function openExerciseFormModal({ exercise = null, defaultBodyPart = "胸", onSaved = null } = {}) {
  const isEdit = Boolean(exercise);
  const parts = getAllBodyParts(state.exercises);
  const initialPart = exercise ? exercise.bodyPart : defaultBodyPart;

  const chipsHtml = parts
    .map(
      (part) =>
        `<button type="button" class="part-chip ${part === initialPart ? "selected" : ""}" data-pick-part="${escapeHtml(part)}">${escapeHtml(part)}</button>`
    )
    .join("");

  openModal({
    title: isEdit ? "種目を編集" : "部位・種目を追加",
    bodyHtml: `
      <form id="exercise-modal-form">
        <div class="form-group">
          <label class="form-label">部位（選択または新しい部位名を入力）</label>
          <div class="part-chips">${chipsHtml}</div>
          <input id="ex-body-part" type="text" class="form-input" value="${escapeHtml(initialPart)}" placeholder="例：胸 / 背中 / 脚" required />
        </div>
        <div class="form-group">
          <label class="form-label" for="ex-name">種目名</label>
          <input id="ex-name" type="text" class="form-input" value="${escapeHtml(exercise?.name || "")}" placeholder="例：インクラインダンベルプレス" required />
        </div>
        <div class="form-group">
          <label class="checkbox-row">
            <input id="ex-bodyweight" type="checkbox" ${exercise?.isBodyweight ? "checked" : ""} />
            <span>自重種目として扱う（初期入力を回数のみにする）</span>
          </label>
        </div>
        <div class="form-group">
          <label class="form-label" for="ex-setting-note">設定メモ（椅子高さ・ラック位置など）</label>
          <input id="ex-setting-note" type="text" class="form-input" value="${escapeHtml(exercise?.settingNote || "")}" placeholder="例：シート4、パッド2" />
        </div>
        <button type="submit" class="btn btn-primary btn-block">${isEdit ? "変更を保存" : "種目を追加"}</button>
      </form>
      ${
        isEdit
          ? `
            <div style="margin-top:16px; padding-top:12px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:8px;">
              <div style="display:flex; gap:8px;">
                <button type="button" class="btn btn-secondary btn-sm" style="flex:1;" id="btn-ex-move-up">並び順を上へ ▲</button>
                <button type="button" class="btn btn-secondary btn-sm" style="flex:1;" id="btn-ex-move-down">並び順を下へ ▼</button>
              </div>
              <button type="button" class="btn btn-secondary btn-sm btn-block" id="btn-ex-archive">
                ${exercise.archived ? "種目一覧に再表示する" : "種目一覧から非表示にする（履歴は残る）"}
              </button>
              <button type="button" class="btn btn-danger-soft btn-sm btn-block" id="btn-ex-delete">この種目を完全削除</button>
            </div>
          `
          : ""
      }
    `,
    onMount: (root) => {
      const partInput = root.querySelector("#ex-body-part");
      root.querySelectorAll("[data-pick-part]").forEach((chip) => {
        chip.addEventListener("click", () => {
          partInput.value = chip.dataset.pickPart;
          root.querySelectorAll("[data-pick-part]").forEach((c) => c.classList.remove("selected"));
          chip.classList.add("selected");
        });
      });

      const form = root.querySelector("#exercise-modal-form");
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const name = root.querySelector("#ex-name").value.trim();
        const bodyPart = partInput.value.trim() || "その他";
        const isBodyweight = root.querySelector("#ex-bodyweight").checked;
        const settingNote = root.querySelector("#ex-setting-note").value;
        if (!name) {
          showToast("種目名を入力してください");
          return;
        }
        const maxOrder = state.exercises.reduce((m, item) => Math.max(m, Number(item.order) || 0), 0);
        const now = nowISO();
        const target = isEdit
          ? { ...exercise, name, bodyPart, isBodyweight, settingNote, updatedAt: now }
          : sanitizeExercise(
              {
                id: generateId("ex"),
                name,
                bodyPart,
                isBodyweight,
                settingNote,
                order: maxOrder + 1,
                archived: false,
                createdAt: now,
                updatedAt: now,
              },
              maxOrder + 1
            );
        const saved = await persistExerciseNow(target);
        closeModal();
        showToast(isEdit ? "種目を更新しました" : `「${saved.name}」を追加しました`);
        if (onSaved) {
          await onSaved(saved);
        } else {
          render();
        }
      });

      if (isEdit) {
        const move = async (dir) => {
          const samePart = state.exercises
            .filter((item) => item.bodyPart === exercise.bodyPart && !item.archived)
            .sort((a, b) => a.order - b.order);
          const idx = samePart.findIndex((item) => item.id === exercise.id);
          const swapIdx = idx + dir;
          if (idx < 0 || swapIdx < 0 || swapIdx >= samePart.length) {
            showToast("これ以上移動できません");
            return;
          }
          const tmpOrder = samePart[idx].order;
          samePart[idx].order = samePart[swapIdx].order;
          samePart[swapIdx].order = tmpOrder;
          await saveExercisesBulk([samePart[idx], samePart[swapIdx]]);
          await reloadFromDb();
          closeModal();
          render();
          showToast("並び順を変更しました");
        };
        root.querySelector("#btn-ex-move-up")?.addEventListener("click", () => move(-1));
        root.querySelector("#btn-ex-move-down")?.addEventListener("click", () => move(1));

        root.querySelector("#btn-ex-archive")?.addEventListener("click", async () => {
          await persistExerciseNow({ ...exercise, archived: !exercise.archived });
          closeModal();
          render();
          showToast(exercise.archived ? "種目を再表示しました" : "種目を非表示にしました");
        });

        root.querySelector("#btn-ex-delete")?.addEventListener("click", async () => {
          const usedCount = state.sessions.filter((s) =>
            s.entries.some((e) => e.exerciseId === exercise.id)
          ).length;
          const msg =
            usedCount > 0
              ? `「${exercise.name}」は${usedCount}件のセッションで記録されています。完全削除しますか？（履歴を残す場合は「非表示」がおすすめです）`
              : `「${exercise.name}」を完全削除しますか？`;
          if (!window.confirm(msg)) return;
          await deleteExerciseRecord(exercise.id);
          state.exercises = state.exercises.filter((e) => e.id !== exercise.id);
          closeModal();
          render();
          showToast("種目を削除しました");
        });
      }
    },
  });
}

function openExerciseHistoryModal(exerciseId) {
  const ex = getExerciseById(exerciseId);
  const best = getExerciseAllTimeBest(state.sessions, exerciseId);
  const history = getExerciseHistory(state.sessions, exerciseId);
  const bestCopy = buildBestSummaryText(best, ex);

  const historyHtml =
    history.length === 0
      ? `<div class="empty-state">この種目の記録はまだありません。</div>`
      : history
          .map((item) => {
            const setsLines = item.sets
              .map((s, idx) => {
                const w = s.weightKg !== null ? `${formatWeightCompact(s.weightKg)} kg` : "自重";
                const rm = calculateEstimated1RM(s.weightKg, s.reps);
                const rmStr = rm !== null ? ` (1RM ${formatNumber1(round1(rm))}kg)` : "";
                return `<div class="history-set-line">${idx + 1}. ${escapeHtml(w)} × ${s.reps}回${escapeHtml(rmStr)}</div>`;
              })
              .join("");
            return `
              <div class="history-entry-card">
                <div class="history-entry-head">
                  <span>${escapeHtml(formatDateWithWeekday(item.date))}${item.label ? ` ・ ${escapeHtml(item.label)}` : ""}</span>
                  ${item.best1RM !== null ? `<span class="pill pill-gold">1RM ${formatNumber1(item.best1RM)}kg</span>` : ""}
                </div>
                ${setsLines}
                ${item.note ? `<div style="margin-top:6px; font-size:12px; color:var(--text-secondary);">📝 ${escapeHtml(item.note)}</div>` : ""}
              </div>
            `;
          })
          .join("");

  openModal({
    title: `${ex ? ex.name : "種目"} の履歴`,
    bodyHtml: `
      <div style="background:var(--gold-bg); border:1px solid var(--gold-border); border-radius:10px; padding:10px 12px; margin-bottom:12px;">
        <div style="font-size:12px; font-weight:700; color:#b45309;">🏆 通算ベスト（表示時計算）</div>
        <div style="font-size:15px; font-weight:800; color:#92400e; margin-top:2px;">${escapeHtml(bestCopy.main)}</div>
        <div style="font-size:12px; color:#b45309; margin-top:2px;">${escapeHtml(bestCopy.sub)}</div>
      </div>
      ${
        ex?.settingNote
          ? `<div style="margin-bottom:12px; padding:8px 10px; border-radius:8px; background:var(--surface-subtle); font-size:13px;">⚙️ <strong>設定メモ:</strong> ${escapeHtml(ex.settingNote)}</div>`
          : ""
      }
      ${historyHtml}
    `,
  });
}

function openSessionSettingsModal() {
  const session = getActiveSession();
  if (!session) return;

  openModal({
    title: "セッションの編集",
    bodyHtml: `
      <form id="session-settings-form">
        <div class="form-group">
          <label class="form-label" for="ses-date-input">日付</label>
          <input id="ses-date-input" type="date" class="form-input" value="${escapeHtml(session.date)}" required />
        </div>
        <div class="form-group">
          <label class="form-label" for="ses-label-input">セッション名（任意・朝/夜/自宅/ジムなど）</label>
          <div class="part-chips">
            <button type="button" class="part-chip" data-quick-label="朝">朝</button>
            <button type="button" class="part-chip" data-quick-label="夜">夜</button>
            <button type="button" class="part-chip" data-quick-label="自宅">自宅</button>
            <button type="button" class="part-chip" data-quick-label="ジム">ジム</button>
            <button type="button" class="part-chip" data-quick-label="">空にする</button>
          </div>
          <input id="ses-label-input" type="text" class="form-input" value="${escapeHtml(session.label || "")}" placeholder="空欄でもOK（セッション1 等と表示）" />
        </div>
        <button type="submit" class="btn btn-primary btn-block">保存</button>
      </form>
      <div style="margin-top:16px; padding-top:12px; border-top:1px solid var(--border);">
        <button type="button" class="btn btn-danger-soft btn-sm btn-block" id="btn-delete-session">このセッションを削除</button>
      </div>
    `,
    onMount: (root) => {
      const labelInput = root.querySelector("#ses-label-input");
      root.querySelectorAll("[data-quick-label]").forEach((btn) => {
        btn.addEventListener("click", () => {
          labelInput.value = btn.dataset.quickLabel;
        });
      });

      root.querySelector("#session-settings-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const nextDate = root.querySelector("#ses-date-input").value;
        if (!nextDate) return;
        session.date = nextDate;
        session.label = labelInput.value.trim();
        await persistSessionNow(session);
        state.activeDate = nextDate;
        closeModal();
        render();
        showToast("セッションを更新しました");
      });

      root.querySelector("#btn-delete-session").addEventListener("click", async () => {
        if (!window.confirm(`${formatDateSlash(session.date)} のこのセッションを削除しますか？`)) {
          return;
        }
        await deleteSessionRecord(session.id);
        state.sessions = state.sessions.filter((s) => s.id !== session.id);
        closeModal();
        showToast("セッションを削除しました");
        await navigate("home", { sessionId: null, entryId: null });
      });
    },
  });
}

function openPasteImportModal() {
  openModal({
    title: "テキスト貼り付けインポート",
    bodyHtml: `
      <form id="paste-import-form">
        <div class="form-group">
          <label class="form-label" for="paste-import-text">JSON または CSV のテキストを貼り付け</label>
          <textarea id="paste-import-text" class="form-textarea" rows="8" placeholder='{"schemaVersion": 1, ...} または date,exercise_name,weight_kg,reps...'></textarea>
        </div>
        <button type="submit" class="btn btn-primary btn-block">内容を確認する</button>
      </form>
    `,
    onMount: (root) => {
      root.querySelector("#paste-import-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const text = root.querySelector("#paste-import-text").value;
        if (!text.trim()) {
          showToast("テキストを貼り付けてください");
          return;
        }
        closeModal();
        prepareImportPreview(text);
      });
    },
  });
}

// ============================================================================
// Export Helpers
// ============================================================================

async function runExport(format, delivery) {
  await flushPendingSaves();
  const isJson = format === "json";
  const content = isJson
    ? serializeExportJson({
        exercises: state.exercises,
        sessions: state.sessions,
        feedbackNotes: state.feedbackNotes,
      })
    : serializeExportCsv({
        exercises: state.exercises,
        sessions: state.sessions,
      });
  const filename = buildExportFilename(format);
  const mimeType = isJson ? "application/json;charset=utf-8" : "text/csv;charset=utf-8";

  try {
    if (delivery === "copy") {
      await copyTextToClipboard(content);
      showToast(`${format.toUpperCase()} をクリップボードにコピーしました`);
    } else if (delivery === "download") {
      downloadTextFile({ filename, content, mimeType });
      showToast(`${filename} を保存しました`);
    } else {
      const res = await shareTextFile({
        filename,
        content,
        mimeType,
        title: `筋トレ記録 (${format.toUpperCase()})`,
      });
      showToast(res === "shared" ? "共有シートを開きました" : `${filename} を保存しました`);
    }
    const exportedAt = nowISO();
    await setMetaValue("lastExportedAt", exportedAt);
    state.meta.lastExportedAt = exportedAt;
    if (state.view === "data") render();
  } catch (err) {
    if (err && err.name === "AbortError") return;
    showToast(`エクスポートに失敗しました: ${err.message || err}`, 3200);
  }
}

// ============================================================================
// Global Delegated Event Handlers
// ============================================================================

async function handleAction(action, target) {
  switch (action) {
    case "go-home":
      await navigate("home", { entryId: null });
      return;

    case "quick-export-json":
      await runExport("json", "share");
      return;

    case "cal-prev":
      if (state.calendarMonth === 0) {
        state.calendarYear -= 1;
        state.calendarMonth = 11;
      } else {
        state.calendarMonth -= 1;
      }
      render();
      return;

    case "cal-next":
      if (state.calendarMonth === 11) {
        state.calendarYear += 1;
        state.calendarMonth = 0;
      } else {
        state.calendarMonth += 1;
      }
      render();
      return;

    case "cal-today": {
      const now = new Date();
      state.calendarYear = now.getFullYear();
      state.calendarMonth = now.getMonth();
      render();
      return;
    }

    case "open-date":
      await openDateSession(target.dataset.date);
      return;

    case "open-today":
      await openDateSession(todayISO());
      return;

    case "add-today-session":
      await openDateSession(todayISO(), { forceNew: true });
      showToast("今日の新しいセッションを追加しました");
      return;

    case "open-session": {
      const s = getSessionById(target.dataset.sessionId);
      if (s) await navigate("session", { date: s.date, sessionId: s.id, entryId: null });
      return;
    }

    case "switch-session": {
      const s = getSessionById(target.dataset.sessionId);
      if (s) await navigate("session", { date: s.date, sessionId: s.id, entryId: null });
      return;
    }

    case "add-same-day-session": {
      const s = getActiveSession();
      if (s) {
        await openDateSession(s.date, { forceNew: true });
        showToast("同日に新しいセッションを追加しました");
      }
      return;
    }

    case "open-session-settings":
      openSessionSettingsModal();
      return;

    case "open-pick-exercise":
      state.pickSearch = "";
      await navigate("pickExercise");
      return;

    case "back-to-session":
      await navigate("session", { entryId: null });
      return;

    case "toggle-part-expand": {
      const part = target.dataset.bodyPart;
      if (state.expandedParts.has(part)) {
        state.expandedParts.delete(part);
      } else {
        state.expandedParts.add(part);
      }
      render();
      return;
    }

    case "select-exercise": {
      const session = getActiveSession();
      const exId = target.dataset.exerciseId;
      if (!session || !exId) return;
      let entry = session.entries.find((e) => e.exerciseId === exId);
      if (!entry) {
        const ex = getExerciseById(exId);
        const prev = getPreviousExerciseRecord(state.sessions, exId, session);
        const firstSet = getSuggestedNextSet([], prev, Boolean(ex?.isBodyweight));
        entry = {
          id: generateId("ent"),
          exerciseId: exId,
          note: "",
          sets: [firstSet],
        };
        session.entries.push(entry);
        await persistSessionNow(session);
      }
      await navigate("entry", { entryId: entry.id });
      return;
    }

    case "open-entry": {
      const entryId = target.dataset.entryId;
      const session = getActiveSession();
      const entry = session?.entries.find((e) => e.id === entryId);
      if (entry && entry.sets.length === 0) {
        const ex = getExerciseById(entry.exerciseId);
        const prev = getPreviousExerciseRecord(state.sessions, entry.exerciseId, session);
        entry.sets.push(getSuggestedNextSet([], prev, Boolean(ex?.isBodyweight)));
        await persistSessionNow(session);
      }
      await navigate("entry", { entryId });
      return;
    }

    case "move-entry-up":
    case "move-entry-down": {
      const session = getActiveSession();
      if (!session) return;
      const idx = Number(target.dataset.entryIdx);
      const swapIdx = action === "move-entry-up" ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= session.entries.length) return;
      const tmp = session.entries[idx];
      session.entries[idx] = session.entries[swapIdx];
      session.entries[swapIdx] = tmp;
      await persistSessionNow(session);
      render();
      return;
    }

    case "delete-set-from-card": {
      const session = getActiveSession();
      if (!session) return;
      const entry = session.entries.find((e) => e.id === target.dataset.entryId);
      const setIdx = Number(target.dataset.setIndex);
      if (!entry || setIdx < 0 || setIdx >= entry.sets.length) return;
      entry.sets.splice(setIdx, 1);
      await persistSessionNow(session);
      render();
      showToast("セットを削除しました");
      return;
    }

    case "toggle-entry-weight-mode": {
      const entry = getActiveEntry();
      if (!entry) return;
      const ex = getExerciseById(entry.exerciseId);
      const currentlyShown = shouldShowWeightInput(entry, ex);
      if (currentlyShown) {
        // 自重のみモードへ（既存の重さ入力が全て空なら切替、入っている場合は確認）
        const hasWeights = entry.sets.some((s) => s.weightKg !== null && s.weightKg !== "");
        if (hasWeights && !window.confirm("この種目の今回の重さ入力をクリアして自重のみにしますか？")) {
          return;
        }
        entry.sets.forEach((s) => {
          s.weightKg = null;
        });
        state.forceWeightInputForEntryId = null;
        if (ex && !ex.isBodyweight) {
          showToast("このセットの重さを空欄（自重）にしました");
        }
        const session = getActiveSession();
        if (session) await persistSessionNow(session);
      } else {
        state.forceWeightInputForEntryId = entry.id;
      }
      render();
      return;
    }

    case "copy-prev-record": {
      const session = getActiveSession();
      const entry = getActiveEntry();
      if (!session || !entry) return;
      const prev = getPreviousExerciseRecord(state.sessions, entry.exerciseId, session);
      if (!prev || prev.sets.length === 0) return;
      const hasExisting = entry.sets.some(isValidRecordedSet);
      if (
        entry.sets.length > 1 &&
        hasExisting &&
        !window.confirm("現在入力中のセットを前回の全セットで置き換えますか？")
      ) {
        return;
      }
      entry.sets = prev.sets.map((s) => sanitizeSet(s));
      await persistSessionNow(session);
      render();
      showToast(`前回（${formatDateSlash(prev.date)}）の ${prev.sets.length} セットをコピーしました`);
      return;
    }

    case "add-set-row": {
      const session = getActiveSession();
      const entry = getActiveEntry();
      if (!session || !entry) return;
      const ex = getExerciseById(entry.exerciseId);
      const prev = getPreviousExerciseRecord(state.sessions, entry.exerciseId, session);
      const nextSet = getSuggestedNextSet(entry.sets, prev, Boolean(ex?.isBodyweight));
      entry.sets.push(nextSet);
      await persistSessionNow(session);
      render();
      return;
    }

    case "delete-set-in-entry": {
      const session = getActiveSession();
      const entry = getActiveEntry();
      if (!session || !entry) return;
      const idx = Number(target.dataset.setIndex);
      entry.sets.splice(idx, 1);
      await persistSessionNow(session);
      render();
      return;
    }

    case "clear-set-field": {
      const session = getActiveSession();
      const entry = getActiveEntry();
      if (!session || !entry) return;
      const idx = Number(target.dataset.setIndex);
      const field = target.dataset.field;
      if (!entry.sets[idx]) return;
      entry.sets[idx][field] = null;
      await persistSessionNow(session);
      render();
      return;
    }

    case "step-set": {
      const session = getActiveSession();
      const entry = getActiveEntry();
      if (!session || !entry) return;
      const idx = Number(target.dataset.setIndex);
      const field = target.dataset.field;
      const delta = Number(target.dataset.delta);
      const set = entry.sets[idx];
      if (!set) return;
      const current = Number(set[field]) || 0;
      const next = Math.max(0, Math.round((current + delta) * 100) / 100);
      set[field] = field === "reps" ? Math.round(next) : next;
      await persistSessionNow(session);
      render();
      return;
    }

    case "remove-entry-from-session": {
      const session = getActiveSession();
      const entry = getActiveEntry();
      if (!session || !entry) return;
      const ex = getExerciseById(entry.exerciseId);
      if (!window.confirm(`「${ex ? ex.name : "この種目"}」を今日のセッションから削除しますか？`)) {
        return;
      }
      session.entries = session.entries.filter((e) => e.id !== entry.id);
      await persistSessionNow(session);
      showToast("種目をセッションから削除しました");
      await navigate("session", { entryId: null });
      return;
    }

    case "open-new-exercise": {
      const defaultPart = target.dataset.bodyPart || "胸";
      openExerciseFormModal({
        defaultBodyPart: defaultPart,
        onSaved: async (savedEx) => {
          if (state.view === "pickExercise") {
            const session = getActiveSession();
            if (session) {
              const entry = {
                id: generateId("ent"),
                exerciseId: savedEx.id,
                note: "",
                sets: [{ weightKg: null, reps: null }],
              };
              session.entries.push(entry);
              await persistSessionNow(session);
              await navigate("entry", { entryId: entry.id });
              return;
            }
          }
          render();
        },
      });
      return;
    }

    case "open-edit-exercise": {
      const ex = getExerciseById(target.dataset.exerciseId);
      if (ex) openExerciseFormModal({ exercise: ex });
      return;
    }

    case "open-exercise-history":
      openExerciseHistoryModal(target.dataset.exerciseId);
      return;

    case "set-feedback-filter":
      state.feedbackFilter = target.dataset.filter;
      render();
      return;

    case "toggle-feedback-status": {
      const note = state.feedbackNotes.find((n) => n.id === target.dataset.noteId);
      if (!note) return;
      note.status = note.status === "done" ? "open" : "done";
      await saveFeedbackNote(note);
      render();
      return;
    }

    case "delete-feedback-note": {
      const id = target.dataset.noteId;
      if (!window.confirm("この要望メモを削除しますか？")) return;
      await deleteFeedbackNoteRecord(id);
      state.feedbackNotes = state.feedbackNotes.filter((n) => n.id !== id);
      render();
      showToast("要望メモを削除しました");
      return;
    }

    case "export-json-share":
      await runExport("json", "share");
      return;
    case "export-json-download":
      await runExport("json", "download");
      return;
    case "export-json-copy":
      await runExport("json", "copy");
      return;
    case "export-csv-share":
      await runExport("csv", "share");
      return;
    case "export-csv-download":
      await runExport("csv", "download");
      return;
    case "export-csv-copy":
      await runExport("csv", "copy");
      return;

    case "open-paste-import":
      openPasteImportModal();
      return;

    case "change-import-mode":
      if (state.pendingImport) {
        state.pendingImport.mode = target.value;
      }
      return;

    case "cancel-import":
      state.pendingImport = null;
      render();
      return;

    case "confirm-import": {
      if (!state.pendingImport) return;
      const { kind, parsed, mode } = state.pendingImport;
      if (mode === "replace" && kind === "json") {
        if (!window.confirm("現在の端末内データをすべて置き換えて復元します。よろしいですか？")) {
          return;
        }
        await replaceAllData(parsed.data);
      } else {
        await mergeImportedData(parsed.data);
      }
      await reloadFromDb();
      state.pendingImport = null;
      render();
      showToast(`${kind.toUpperCase()} のインポートが完了しました`);
      return;
    }

    default:
      break;
  }
}

document.addEventListener("click", (e) => {
  const tabBtn = e.target.closest("[data-tab]");
  if (tabBtn) {
    const tab = tabBtn.dataset.tab;
    navigate(tab, { entryId: null });
    return;
  }

  const actionEl = e.target.closest("[data-action]");
  if (actionEl) {
    // テーブル行クリックと内部の削除ボタンの衝突を防止
    if (actionEl.dataset.action === "delete-set-from-card") {
      e.stopPropagation();
    }
    handleAction(actionEl.dataset.action, actionEl);
  }
});

document.addEventListener("change", (e) => {
  const actionEl = e.target.closest("[data-action]");
  if (actionEl && actionEl.dataset.action === "change-import-mode") {
    handleAction("change-import-mode", actionEl);
  }
});

// ============================================================================
// Bootstrap & Service Worker
// ============================================================================

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register("./sw.js");
    reg.addEventListener("updatefound", () => {
      const next = reg.installing;
      if (!next) return;
      next.addEventListener("statechange", () => {
        if (next.state === "installed" && navigator.serviceWorker.controller) {
          showToast("新しいバージョンが利用可能です（再起動で反映）", 4000);
        }
      });
    });
  } catch (err) {
    console.warn("Service Worker 登録をスキップ:", err);
  }
}

async function init() {
  try {
    await reloadFromDb();
    render();
    registerServiceWorker();
  } catch (err) {
    console.error(err);
    $main.innerHTML = `<div class="empty-state">初期化に失敗しました: ${escapeHtml(err.message || err)}</div>`;
  }
}

window.addEventListener("pagehide", () => {
  flushPendingSaves();
});

init();
