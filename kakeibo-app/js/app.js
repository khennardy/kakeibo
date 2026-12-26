import * as db from './db.js';
import { encryptBackup, decryptBackup, createBackupKey, encryptBackupWithKey } from './crypto.js';
import {
  DEFAULT_CATEGORIES, formatYen, todayISO, monthOf, shiftMonth, monthLabel, dayLabel,
  parseAmount, summarize, groupByDate, validateBackupData, newId,
  dailyExpense, monthlyTrend, recentEntries, cleanBudgets, daysInMonth, applyPresetBudgets,
} from './logic.js';
import { categoryBadge, categoryStyle, iconSvg } from './categories.js';
import { PRESET_BUDGETS } from './preset.js';
import { GOOGLE_CLIENT_ID } from './config.js';
import { monthCsv, csvFileName } from './report.js';
import { buildPdf, renderReportPages } from './pdf.js';
import { searchEntries, cleanQuick, sameQuick, quickLabel, MAX_QUICK, cleanGoals, goalStatus } from './extras.js';
import { imageToBase64, readReceipt, receiptEntries, ReceiptError, PROVIDERS } from './receipt.js';
import {
  cleanProfile, cleanRecurring, generateRecurring, firstMonthFor, suggestBudgets, monthPlan,
  FIXED_SUGGESTIONS, SAVINGS_RATE, RULE_KINDS, toTargetBudgets, upsertRule,
} from './recurring.js';
import {
  buildAuthUrl, parseAuthResponse, newState, autoBackupAction, backupFileName,
  findOrCreateFolder, uploadBackup, listBackups, pruneBackups, downloadBackup, revokeToken, DriveAuthError,
} from './drive.js';

export const APP_VERSION = '1.9.6';
const BACKUP_REMIND_DAYS = 14;
const VIEWS = ['home', 'history', 'budget', 'summary', 'settings'];

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// 文字はすべて textContent で入れる（メモに何を書いても画面が壊れないように）
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

const state = {
  entries: [],
  categories: structuredClone(DEFAULT_CATEGORIES),
  budgets: {},
  profile: cleanProfile({}),
  recurring: [],
  quick: [],
  goals: [],
  budgetEditing: false,
  type: 'expense',
  category: null,
  editingId: null,
  month: monthOf(todayISO()),
  catType: 'expense',
  view: 'home',
};

// 大きな金額は ¥ を小さく添える
function setMoney(el, text) {
  const m = /^([+−-]?)¥(.*)$/.exec(text);
  if (!m) { el.textContent = text; return; }
  el.replaceChildren(m[1], h('span', { class: 'y', text: '¥' }), m[2]);
}

// アプリを使い始めた日（はじめの設定をした日か、いちばん古い記録の日の早いほう）
function usageStart() {
  let first = state.profile.setupDate || null;
  for (const e of state.entries) if (!first || e.date < first) first = e.date;
  return first;
}

function planFor(month) {
  return monthPlan({
    entries: state.entries, month, today: todayISO(), budgets: state.budgets,
    rules: state.recurring, salary: state.profile.salary, startDate: usageStart(),
  });
}

// 収入を3つに分けた棒：固定費（手が出せない）・目標予算（おさえる）・貯金（残す）。目標を超えた分は赤で、貯金から減らす
function bucketBar({ income, fixed, target, over = 0 }) {
  const save = Math.max(0, income - fixed - target - over);
  const overShown = Math.min(over, Math.max(0, income - fixed - target));
  const base = Math.max(income, fixed + target + overShown, 1);
  const seg = (cls, v, label) => {
    const el = h('span', { class: cls, title: label });
    el.style.width = `${(Math.max(0, v) / base) * 100}%`;
    return el;
  };
  return h('span', { class: 'stack', role: 'img', 'aria-label': `固定費 ${formatYen(fixed)}、目標予算 ${formatYen(target)}、貯金 ${formatYen(save)}` },
    seg('b-fixed', fixed, '固定費'), seg('b-target', target, '目標予算'), seg('b-over', overShown, '目標を超えた分'), seg('b-save', save, '貯金'));
}

// 収入に対する割合（収入がないときは出さない）
const pctOf = (v, income) => (income > 0 ? `${Math.round((v / income) * 100)}%` : '');

function bucketRow(cls, name, note, value, sub, subCls = '', valCls = '', pct = '') {
  return h('span', { class: 'bk-row' },
    h('span', { class: `bk-dot ${cls}` }),
    h('span', { class: 'bk-name' }, name, h('small', { text: note })),
    h('span', { class: `bk-val ${valCls}` }, value, pct ? h('span', { class: 'bk-pct', text: pct }) : null),
    sub ? h('span', { class: `bk-sub ${subCls}`, text: sub }) : null);
}

function bucketNodes(plan) {
  const v = plan.variable;
  const f = plan.fixed;
  const income = plan.income.amount;
  const nextItems = f.items.filter((i) => i.status === 'next').map((i) => i.name);
  const fixedSub = [`支払いずみ ${formatYen(f.paid)}`, f.left ? `これから ${formatYen(f.left)}` : '', nextItems.length ? `${nextItems.join('・')}は来月から` : '']
    .filter(Boolean).join('・');
  const targetSub = plan.hasBudgets
    ? `使った ${formatYen(v.spent)} / ${formatYen(v.limit)}${v.prorated ? '（今月は日割り）' : ''}${v.left < 0 ? `・${formatYen(-v.left)} オーバー` : ''}`
    : `目標予算がないので、収入 − 固定費 を使えるお金にしています（使った ${formatYen(v.spent)}）`;
  let saveVal = '—';
  let saveSub = '月収を入れるか収入を記録すると計算します';
  let saveCls = '';
  let saveValCls = '';
  if (income > 0) {
    saveVal = plan.savingsNow < 0 ? `−${formatYen(-plan.savingsNow)}` : formatYen(plan.savingsNow);
    saveValCls = plan.savingsNow < 0 ? 'neg' : '';
    if (plan.over > 0) { saveSub = `目標予算を超えた ${formatYen(plan.over)} の分、予定の ${formatYen(plan.savings)} から減っています`; saveCls = 'neg'; }
    else if (plan.savings < 0) { saveSub = '収入より固定費と目標予算のほうが多くなっています'; saveCls = 'neg'; }
    else saveSub = `収入${plan.income.estimated ? '（見込み）' : ''} ${formatYen(income)} − 固定費 − 目標予算`;
    if (!plan.hasBudgets) { saveVal = '—'; saveSub = '目標予算を決めると、残せるお金がわかります'; saveCls = ''; saveValCls = ''; }
  }
  return [
    income > 0 || f.total || v.fullLimit ? bucketBar({ income, fixed: f.total, target: plan.hasBudgets ? v.fullLimit : 0, over: plan.hasBudgets ? plan.over : 0 }) : null,
    bucketRow('b-fixed', '固定費', '手が出せない', formatYen(f.total), fixedSub, '', '', pctOf(f.total, income)),
    bucketRow('b-target', '目標予算', 'おさえる', plan.hasBudgets ? formatYen(v.fullLimit) : '—', targetSub, plan.hasBudgets ? `lv-${v.level}` : '', '',
      plan.hasBudgets ? pctOf(v.fullLimit, income) : ''),
    bucketRow('b-save', '貯金', '残す', saveVal, saveSub, saveCls, saveValCls, saveVal === '—' ? '' : pctOf(plan.savingsNow, income)),
  ];
}

const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${formatYen(Math.abs(n))}`;
const amountText = (e) => `${e.type === 'income' ? '+' : '−'}${formatYen(e.amount)}`;

// 金額が枠からはみ出すときは、入るまで文字を小さくする
function fitAmounts(els) {
  for (const el of els) {
    el.style.fontSize = '';
    let size = parseFloat(window.getComputedStyle(el).fontSize) || 18;
    while (el.scrollWidth > el.clientWidth && size > 11) {
      size -= 1;
      el.style.fontSize = `${size}px`;
    }
  }
}

// ---------- 画面切り替え ----------
function showView(name) {
  if (name !== 'budget') state.budgetEditing = false;
  state.view = name;
  for (const v of $$('.view')) v.classList.toggle('active', v.id === `view-${name}`);
  const idx = VIEWS.indexOf(name);
  if (idx >= 0) $('.tab-thumb').style.transform = `translateX(${idx * 100}%)`;
  document.body.classList.toggle('in-setup', name === 'setup');
  for (const b of $$('.tabbar button')) {
    const on = b.dataset.view === name;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  render();
  window.scrollTo(0, 0);
}

let toastTimer;
function toast(message, action) {
  const t = $('#toast');
  t.replaceChildren(h('span', { text: message }));
  if (action) t.append(h('button', { type: 'button', class: 'link', text: action.label, onclick: action.run }));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 8000 : 2600);
}

// confirm() の代わり（見た目をそろえるため）
function confirmDialog({ title, message = '', ok = 'OK', danger = false }) {
  const dlg = $('#confirm-dialog');
  $('#confirm-title').textContent = title;
  $('#confirm-msg').textContent = message;
  const okBtn = $('#confirm-ok');
  okBtn.textContent = ok;
  okBtn.dataset.danger = danger ? '1' : '';
  return new Promise((resolve) => {
    const done = (v) => { cleanup(); if (dlg.open) dlg.close(); resolve(v); };
    const onOk = (ev) => { ev.preventDefault(); done(true); };
    const onCancel = () => done(false);
    const onEsc = (ev) => { ev.preventDefault(); done(false); };
    function cleanup() {
      $('#confirm-form').removeEventListener('submit', onOk);
      $('#confirm-cancel').removeEventListener('click', onCancel);
      dlg.removeEventListener('cancel', onEsc);
    }
    $('#confirm-form').addEventListener('submit', onOk);
    $('#confirm-cancel').addEventListener('click', onCancel);
    dlg.addEventListener('cancel', onEsc);
    dlg.showModal();
  });
}

function setSegment(group, right) {
  group.classList.toggle('right', right);
}

// ---------- 入力 ----------
function setType(type) {
  state.type = type;
  const seg = $('#entry-form .segmented');
  for (const b of $$('button', seg)) b.setAttribute('aria-checked', String(b.dataset.type === type));
  setSegment(seg, type === 'income');
  const cats = state.categories[type];
  if (!cats.includes(state.category)) state.category = cats[0];
  renderCategoryGrid();
}

function renderCategoryGrid() {
  const cats = [...state.categories[state.type]];
  // 編集中の記録のカテゴリが一覧から消えていても選べるようにする
  if (state.category && !cats.includes(state.category)) cats.push(state.category);
  $('#category-grid').replaceChildren(...cats.map((c) => {
    const btn = h('button', {
      type: 'button',
      role: 'radio',
      class: 'cat',
      'aria-checked': String(c === state.category),
      onclick: () => { state.category = c; renderCategoryGrid(); },
    }, categoryBadge(c, state.type), h('span', { text: c }));
    btn.style.setProperty('--c', categoryStyle(c, state.type).color);
    return btn;
  }));
}

function sizeAmount() {
  const input = $('#amount');
  input.size = Math.max(1, input.value.length || 1);
}

function resetForm() {
  state.editingId = null;
  $('#amount').value = '';
  sizeAmount();
  $('#memo').value = '';
  $('#date').value = todayISO();
  $('#form-error').textContent = '';
  $('#form-title').textContent = '記録する';
  $('#save-btn').textContent = '保存する';
  $('#cancel-edit').hidden = true;
  $('#delete-entry').hidden = true;
  setType(state.type);
  if (state.quick) renderQuick();
}

function startEdit(entry) {
  state.editingId = entry.id;
  $('#quick-wrap').hidden = true;
  state.category = entry.category;
  setType(entry.type);
  $('#amount').value = String(entry.amount);
  sizeAmount();
  $('#date').value = entry.date;
  $('#memo').value = entry.memo || '';
  $('#form-title').textContent = '記録を直す';
  $('#save-btn').textContent = '更新する';
  $('#cancel-edit').hidden = false;
  $('#delete-entry').hidden = false;
  showView('home');
  const form = $('#entry-form');
  if (form.scrollIntoView) form.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

async function onSubmit(ev) {
  ev.preventDefault();
  const err = $('#form-error');
  const amount = parseAmount($('#amount').value);
  const date = $('#date').value;
  if (amount == null) { err.textContent = '金額を1円以上の数字で入れてください'; $('#amount').focus(); return; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { err.textContent = '日付を選んでください'; return; }
  if (!state.category) { err.textContent = 'カテゴリを選んでください'; return; }
  err.textContent = '';

  const now = Date.now();
  const old = state.entries.find((e) => e.id === state.editingId);
  const entry = {
    id: old ? old.id : newId(),
    type: state.type,
    amount,
    date,
    category: state.category,
    memo: $('#memo').value.trim().slice(0, 200),
    createdAt: old ? old.createdAt : now,
    updatedAt: now,
    ...(old && old.recurringId ? { recurringId: old.recurringId } : {}),
  };
  try {
    await db.putEntry(entry);
  } catch (e) {
    err.textContent = `保存できませんでした（${e && e.message ? e.message : e}）`;
    return;
  }
  const i = state.entries.findIndex((e) => e.id === entry.id);
  if (i >= 0) state.entries[i] = entry; else state.entries.push(entry);
  const wasEdit = Boolean(old);
  state.month = monthOf(entry.date);
  resetForm();
  if ($('#amount').blur) $('#amount').blur();
  toast(wasEdit ? '更新しました' : saveMessage(entry));
  if (!wasEdit) flashSaved();
  if (wasEdit) showView('history'); else render();
}

let savedTimer;
function flashSaved() {
  const btn = $('#save-btn');
  const check = iconSvg('');
  check.append(svgEl('path', { d: 'M5 12.5l4.5 4.5L19 7.5' }));
  btn.replaceChildren(check, '保存しました');
  btn.classList.add('done');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => {
    btn.classList.remove('done');
    btn.textContent = state.editingId ? '更新する' : '保存する';
  }, 1400);
}

function saveMessage(entry) {
  const base = `${entry.category} ${amountText(entry)} を記録しました`;
  if (entry.type !== 'expense' || entry.recurringId) return base;
  const plan = planFor(monthOf(entry.date));
  const row = plan.variable.rows.find((r) => r.category === entry.category);
  if (!row) return base;
  return row.left >= 0
    ? `${base}。${entry.category}の予算は残り${formatYen(row.left)}です`
    : `${base}。${entry.category}が予算を${formatYen(-row.left)}超えました`;
}

// 記録を1件消す（いつも確かめてから）。消したら true
async function confirmDelete(entry) {
  const ok = await confirmDialog({
    title: 'この記録を削除しますか？',
    message: `${dayLabel(entry.date)} ${entry.category} ${formatYen(entry.amount)}${entry.memo ? `\n${entry.memo}` : ''}`,
    ok: '削除する',
    danger: true,
  });
  if (!ok) return false;
  await db.deleteEntry(entry.id);
  state.entries = state.entries.filter((e) => e.id !== entry.id);
  if (state.editingId === entry.id) resetForm();
  toast('削除しました');
  return true;
}

async function onDelete() {
  const entry = state.entries.find((e) => e.id === state.editingId);
  if (!entry) return;
  if (await confirmDelete(entry)) showView('history');
}

// ---------- 一覧の1行 ----------
// 行にカテゴリの色を持たせる（ホームの色つきブロックに使う。CSPのためstyle属性ではなくCSSOMで入れる）
function withColor(e, el) {
  el.style.setProperty('--c', categoryStyle(e.category, e.type).color);
  return el;
}
function entryRow(e, { showDate = false } = {}) {
  const sub = [showDate ? dayLabel(e.date) : null, e.recurringId ? '毎月' : null, e.memo || null].filter(Boolean).join(' ・ ');
  const row = withColor(e, h('button', { type: 'button', class: 'row-btn', 'data-id': e.id },
    categoryBadge(e.category, e.type),
    h('span', { class: 'row-main' },
      h('span', { class: 'row-title', text: e.category }),
      sub ? h('span', { class: 'row-sub', text: sub }) : null),
    h('span', { class: `row-amt ${e.type === 'income' ? 'pos' : ''}`, text: amountText(e) })));
  const del = h('button', { type: 'button', class: 'swipe-del', tabindex: '-1', 'aria-label': `${e.category} ${amountText(e)}を削除`, text: '削除' });
  const li = h('li', { class: 'swipe' }, del, row);
  attachRowGestures(li, row, del, e);
  return li;
}

// ---------- 行のスワイプと長押し ----------
const SWIPE_OPEN = 88; // 開いたときにずらす幅（px）
let openSwipe = null; // いま開いている行

function closeSwipe(except) {
  if (openSwipe && openSwipe !== except) {
    openSwipe.classList.remove('open');
    openSwipe.querySelector('.row-btn').style.transform = '';
    openSwipe = null;
  }
}

function attachRowGestures(li, row, del, entry) {
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let mode = null; // null → 'swipe' か 'scroll'
  let pressTimer = null;
  let suppressClick = false;
  let base = 0;
  const cancelPress = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };

  row.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    startX = ev.clientX;
    startY = ev.clientY;
    dx = 0;
    mode = null;
    suppressClick = false;
    base = li.classList.contains('open') ? -SWIPE_OPEN : 0;
    closeSwipe(li);
    cancelPress();
    pressTimer = setTimeout(() => {
      pressTimer = null;
      if (mode) return;
      suppressClick = true;
      if (navigator.vibrate) navigator.vibrate(10);
      openRowMenu(entry);
    }, 500);
  });
  row.addEventListener('pointermove', (ev) => {
    const mx = ev.clientX - startX;
    const my = ev.clientY - startY;
    if (!mode) {
      if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
      cancelPress();
      // 横に大きく動いたときだけスワイプ。縦はふつうのスクロールのまま
      mode = Math.abs(mx) > Math.abs(my) * 1.2 ? 'swipe' : 'scroll';
      if (mode === 'swipe') {
        li.classList.add('swiping');
        if (row.setPointerCapture) { try { row.setPointerCapture(ev.pointerId); } catch { /* なくても動く */ } }
      }
    }
    if (mode !== 'swipe') return;
    dx = Math.max(-SWIPE_OPEN * 1.4, Math.min(0, base + mx));
    row.style.transform = `translateX(${dx}px)`;
  });
  const end = () => {
    cancelPress();
    if (mode === 'swipe') {
      suppressClick = true;
      li.classList.remove('swiping');
      const open = dx < -SWIPE_OPEN / 2;
      li.classList.toggle('open', open);
      row.style.transform = open ? `translateX(${-SWIPE_OPEN}px)` : '';
      openSwipe = open ? li : null;
    }
    mode = null;
  };
  row.addEventListener('pointerup', end);
  row.addEventListener('pointercancel', () => {
    cancelPress();
    if (mode === 'swipe') { li.classList.remove('swiping'); row.style.transform = li.classList.contains('open') ? `translateX(${-SWIPE_OPEN}px)` : ''; }
    mode = null;
  });
  row.addEventListener('contextmenu', (ev) => ev.preventDefault());
  row.addEventListener('click', (ev) => {
    if (suppressClick) { ev.preventDefault(); suppressClick = false; return; }
    if (li.classList.contains('open')) { closeSwipe(); return; }
    startEdit(entry);
  });
  del.addEventListener('click', async () => {
    const done = await confirmDelete(entry);
    closeSwipe();
    if (done) render();
  });
}

// 長押しのメニュー（直す・削除する）
function openRowMenu(entry) {
  const dlg = $('#row-menu');
  $('#row-menu-title').textContent = `${entry.category} ${amountText(entry)}`;
  $('#row-menu-sub').textContent = [dayLabel(entry.date), entry.memo].filter(Boolean).join(' ・ ');
  const close = () => { if (dlg.open) dlg.close(); };
  $('#row-menu-edit').onclick = () => { close(); startEdit(entry); };
  const inQuick = state.quick.some((q) => sameQuick(q, entry));
  $('#row-menu-quick').textContent = inQuick ? 'よく使うに入っています' : 'よく使うに入れる';
  $('#row-menu-quick').disabled = inQuick;
  $('#row-menu-quick').onclick = async () => { close(); await addQuick(entry); };
  $('#row-menu-delete').onclick = async () => { close(); if (await confirmDelete(entry)) render(); };
  $('#row-menu-cancel').onclick = close;
  dlg.showModal();
}

// ---------- ホーム ----------
function renderHome() {
  const month = monthOf(todayISO());
  const s = summarize(state.entries, month);
  $('#hero-month').textContent = monthLabel(month).replace(/^\d+年/, '');
  const greet = $('#hero-greet');
  greet.hidden = !state.profile.name;
  greet.textContent = state.profile.name ? `こんにちは、${state.profile.name}さん` : '';
  // 使えるお金 ＝ 日々の予算（予算がないときは 収入 − 固定費）。固定費はここに入れない
  const plan = planFor(month);
  const v = plan.variable;
  const inc = plan.income;
  $('#hero-label').replaceChildren(h('span', { id: 'hero-month', text: monthLabel(month).replace(/^\d+年/, '') }), plan.hasBudgets ? 'の目標予算の残り' : 'に使えるお金の残り');
  setMoney($('#hero-balance'), v.left < 0 ? `−${formatYen(-v.left)}` : formatYen(v.left));
  $('#hero-income').textContent = formatYen(inc.amount);
  $('#hero-income-k').textContent = '収入';
  $('#hero-income-k').title = inc.estimated ? '今月の収入をまだ記録していないので、月収を見込みとして出しています' : '';
  $('#hero-fixed').textContent = formatYen(plan.fixed.total);
  $('#hero-expense').textContent = formatYen(v.spent);
  fitAmounts($$('.hero-stat strong'));
  const meter = $('#hero-meter');
  const note = $('#hero-note');
  if (v.limit > 0) {
    const pct = Math.round(v.ratio * 100);
    meter.style.width = `${Math.min(100, pct)}%`;
    meter.classList.toggle('over', v.left < 0);
    const parts = [v.left < 0 ? `${formatYen(-v.left)} 使いすぎています` : `${pct}% を使いました`];
    if (v.perDay) parts.push(`あと${v.daysLeft}日・1日あたり ${formatYen(v.perDay)}`);
    const over = v.rows.filter((r) => r.level === 'over').map((r) => r.category);
    if (over.length) parts.push(`${over.join('・')}がオーバー`);
    note.textContent = parts.join('。');
  } else {
    meter.style.width = v.spent ? '100%' : '0%';
    meter.classList.remove('over');
    note.textContent = s.count ? '収入を記録するか、はじめの設定で月収を入れると、使えるお金がわかります' : '今月の記録はまだありません';
  }
  renderHomeBudget(month);
  renderGoals();
  renderQuick();
  const recent = recentEntries(state.entries, 5);
  const list = $('#recent-list');
  list.replaceChildren(...recent.map((e) => entryRow(e, { showDate: true })));
  if (!recent.length) list.replaceChildren(h('li', {}, h('p', { class: 'empty', text: '記録するとここに表示されます' })));
}

function renderHomeBudget(month) {
  const plan = planFor(month);
  const card = $('#home-budget');
  card.hidden = !(plan.income.amount > 0 || state.recurring.length || plan.hasBudgets);
  if (card.hidden) return;
  $('#home-buckets').replaceChildren(...bucketNodes(plan));
}

// ---------- 予算 ----------
function renderBudgetRing(b, startDay = 1) {
  const svg = $('#budget-ring');
  const r = 50;
  const c = 2 * Math.PI * r;
  const r2 = 38;
  const c2 = 2 * Math.PI * r2;
  const used = Math.min(1, b.ratio) * c;
  const color = b.level === 'over' ? 'var(--over)' : b.level === 'warn' ? 'var(--warn)' : 'var(--pos)';
  // 内側の細い輪：今月の経過日数（ペースの目安）
  const today = todayISO();
  const dim = daysInMonth(state.month);
  const elapsed = monthOf(today) === state.month
    ? Math.max(0, Number(today.slice(8, 10)) - startDay + 1) / (dim - startDay + 1)
    : (state.month < monthOf(today) ? 1 : 0);
  const ring = svgEl('circle', { cx: 60, cy: 60, r, 'stroke-dasharray': `${used} ${c}` });
  ring.style.stroke = color;
  const pace = svgEl('circle', { cx: 60, cy: 60, r: r2, class: 'inner', 'stroke-dasharray': `${elapsed * c2} ${c2}` });
  pace.style.stroke = 'var(--muted)';
  pace.style.opacity = '.35';
  svg.replaceChildren(
    svgEl('circle', { cx: 60, cy: 60, r, class: 'track' }),
    used > 0 ? ring : svgEl('g', {}),
    svgEl('circle', { cx: 60, cy: 60, r: r2, class: 'track inner' }),
    pace,
  );
}

function renderBudget() {
  const has = Object.keys(state.budgets).length > 0;
  const editing = state.budgetEditing;
  $('#budget-empty').hidden = has || editing;
  $('#budget-overview').hidden = !has || editing;
  $('#budget-list-head').hidden = !has || editing;
  $('#budget-list').hidden = !has || editing;
  $('#budget-form').hidden = !editing;
  const hasPreset = Object.keys(PRESET_BUDGETS).length > 0;
  for (const el of $$('#budget-empty [data-preset], [data-preset-note], #preset-fill')) el.hidden = !hasPreset;
  const own = $('#budget-empty [data-budget-edit]');
  own.classList.toggle('primary', !hasPreset);
  own.classList.toggle('ghost', hasPreset);
  own.textContent = hasPreset ? '自分で決める' : '予算を決める';
  $('#preset-again').hidden = !has || editing || !hasPreset;
  if (hasPreset) renderPresetNotes();
  const plan = planFor(state.month);
  $('#goals-wrap').hidden = editing;
  if (!editing) renderGoals();
  $('#buckets-wrap').hidden = editing;
  $('#fixed-wrap').hidden = editing;
  if (!editing) {
    $('#budget-buckets').replaceChildren(...bucketNodes(plan));
    renderFixedList(plan);
  }
  if (editing) { renderBudgetForm(); $('#unbudgeted-wrap').hidden = true; return; }
  if (!has) { $('#unbudgeted-wrap').hidden = true; return; }

  const v = plan.variable;
  renderBudgetRing(v, v.startDay);
  const pct = $('#budget-pct');
  pct.replaceChildren(String(Math.round(v.ratio * 100)), h('span', { class: 'ring-pct', text: '%' }));
  pct.className = v.level === 'ok' ? '' : `lv-${v.level}`;
  $('#budget-left').textContent = v.left >= 0 ? `残り ${formatYen(v.left)}` : `${formatYen(-v.left)} オーバー`;
  $('#budget-total').textContent = formatYen(v.limit);
  $('#budget-spent').textContent = formatYen(v.spent);
  const perday = $('#budget-perday');
  if (v.daysLeft && v.left > 0) {
    perday.replaceChildren('あと', h('strong', { text: `${v.daysLeft}日` }), '。1日あたり ', h('strong', { text: formatYen(v.perDay) }), ' まで使えます');
  } else if (v.left < 0) {
    perday.textContent = `目標予算を${formatYen(-v.left)}超えています`;
  } else {
    perday.textContent = '';
  }
  const pr = $('#budget-prorate');
  pr.hidden = !v.prorated;
  if (v.prorated) {
    pr.textContent = `${Number(state.month.slice(5))}月は${v.startDay}日から使い始めたので、目標予算は残りの日数の分（1か月分 ${formatYen(v.fullLimit)} のうち ${formatYen(v.limit)}）にしています。`;
  }

  const rows = [...v.rows].sort((x, y) => y.ratio - x.ratio);
  $('#budget-list').replaceChildren(...rows.map((r) => {
    const fill = h('span', { class: r.level === 'ok' ? '' : `lv-${r.level}` });
    fill.style.width = `${Math.min(100, r.ratio * 100)}%`;
    const bar = h('span', { class: 'bbar' }, fill);
    bar.style.setProperty('--c', categoryStyle(r.category, 'expense').color);
    const tag = r.level === 'over' ? h('span', { class: 'tag lv-over', text: 'オーバー' })
      : r.level === 'warn' ? h('span', { class: 'tag lv-warn', text: '残りわずか' }) : null;
    return h('li', {},
      h('div', { class: 'brow' },
        h('div', { class: 'brow-top' },
          categoryBadge(r.category, 'expense'),
          h('span', { class: 'row-main' },
            h('span', { class: 'row-title' }, r.category, tag),
            h('span', { class: 'row-sub', text: `${formatYen(r.spent)} / ${formatYen(r.limit)}` })),
          h('span', { class: 'row-side' },
            h('span', { class: `row-amt ${r.level === 'ok' ? '' : `lv-${r.level}`}`, text: r.left >= 0 ? `残り ${formatYen(r.left)}` : `${formatYen(-r.left)} 超過` }))),
        bar));
  }));

  $('#unbudgeted-wrap').hidden = !v.unbudgeted.length;
  $('#unbudgeted-list').replaceChildren(...v.unbudgeted.map(({ category, amount }) => h('li', {},
    h('div', { class: 'row' },
      categoryBadge(category, 'expense'),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title', text: category })),
      h('span', { class: 'row-amt', text: formatYen(amount) })))));
}

// ---------- 固定費のリストと編集 ----------
const STATUS = { paid: ['支払いずみ', 'st-paid'], upcoming: ['これから', 'st-upcoming'], next: ['来月から', 'st-next'], unpaid: ['記録なし', 'st-unpaid'] };

function renderFixedList(plan) {
  const byId = new Map(plan.fixed.items.map((i) => [i.id, i]));
  const list = $('#fixed-list');
  if (!state.recurring.length) {
    list.replaceChildren(h('li', {}, h('p', { class: 'empty', text: '固定費はまだありません。「＋ 追加」から入れられます' })));
    return;
  }
  const rules = [...state.recurring].sort((a, b) => a.day - b.day);
  list.replaceChildren(...rules.map((r) => {
    const it = byId.get(r.id);
    const st = it ? STATUS[it.status] : null;
    return h('li', {},
      h('button', { type: 'button', class: 'row row-btn fixed-row', 'data-rule': r.id, onclick: () => openFixedDialog(r.id) },
        categoryBadge(r.category, 'expense'),
        h('span', { class: 'row-main' },
          h('span', { class: 'row-title' }, r.name,
            r.kind === 'sub' ? h('span', { class: 'tag st-sub', text: 'サブスク' }) : null,
            st ? h('span', { class: `tag ${st[1]}`, text: st[0] }) : null),
          h('span', { class: 'row-sub', text: `毎月${r.day >= 31 ? '月末' : `${r.day}日`}・${r.category}${r.active ? '' : '・自動で記録しない'}` })),
        h('span', { class: 'row-amt', text: formatYen(it ? it.amount : r.amount) })));
  }));
}

const fixedEdit = { id: null, fromBudget: null };

function openFixedDialog(id = null, preset = null) {
  const r = id ? state.recurring.find((x) => x.id === id) : null;
  fixedEdit.id = r ? r.id : null;
  fixedEdit.fromBudget = preset && preset.fromBudget ? preset.fromBudget : null;
  const d = r || { name: '', amount: '', day: 27, category: 'その他', kind: 'fixed', active: true, ...(preset || {}) };
  $('#fixed-title').textContent = r ? '固定費を直す' : '固定費を追加';
  $('#fd-name').value = d.name || '';
  $('#fd-amount').value = d.amount ? String(d.amount) : '';
  $('#fd-day').value = String(d.day || 27);
  $('#fd-kind').value = d.kind || 'fixed';
  const cats = [...state.categories.expense];
  if (d.category && !cats.includes(d.category)) cats.push(d.category);
  if (!cats.includes('サブスク')) cats.push('サブスク');
  $('#fd-cat').replaceChildren(...cats.map((c) => h('option', { value: c, text: c })));
  $('#fd-cat').value = d.category || 'その他';
  $('#fd-auto').checked = d.active !== false;
  $('#fd-error').textContent = '';
  $('#fd-move').hidden = !r;
  $('#fd-delete').hidden = !r;
  $('#fixed-dialog').showModal();
}

function closeFixedDialog() {
  const dlg = $('#fixed-dialog');
  if (dlg.open) dlg.close();
}

async function saveRules(rules) {
  state.recurring = rules;
  await db.setMeta('recurring', rules);
}

async function saveFixed(ev) {
  ev.preventDefault();
  const amount = parseAmount($('#fd-amount').value);
  const day = intOrNull($('#fd-day').value, 1, 31);
  if (!amount || amount < 1) { $('#fd-error').textContent = '金額を数字で入れてください'; return; }
  if (day == null) { $('#fd-error').textContent = '日は1〜31で入れてください'; return; }
  const category = $('#fd-cat').value || 'その他';
  const draft = {
    id: fixedEdit.id || newRuleId(),
    kind: $('#fd-kind').value in RULE_KINDS ? $('#fd-kind').value : 'fixed',
    name: $('#fd-name').value.trim().slice(0, 40) || category,
    amount, day, category, active: $('#fd-auto').checked,
  };
  await saveRules(upsertRule(state.recurring, draft, todayISO()));
  if (!state.categories.expense.includes(category)) {
    state.categories.expense.push(category);
    await db.setMeta('categories', state.categories);
  }
  // 目標予算から移したときは、そのカテゴリの目標予算を外す
  if (fixedEdit.fromBudget && state.budgets[fixedEdit.fromBudget]) {
    const rest = { ...state.budgets };
    delete rest[fixedEdit.fromBudget];
    state.budgets = rest;
    await db.setMeta('budgets', rest);
    state.budgetEditing = false;
  }
  const added = await runRecurring();
  closeFixedDialog();
  setType(state.type);
  toast(`${draft.name}を固定費に${fixedEdit.id ? '保存' : '追加'}しました${added ? `（${added}件記録）` : ''}`);
  render();
}

async function deleteFixed() {
  const r = state.recurring.find((x) => x.id === fixedEdit.id);
  if (!r) return;
  closeFixedDialog();
  const ok = await confirmDialog({
    title: `${r.name}を固定費から消しますか？`,
    message: 'これからは記録しません。これまでの記録はそのまま残ります。',
    ok: '消す',
    danger: true,
  });
  if (!ok) return;
  await saveRules(state.recurring.filter((x) => x.id !== r.id));
  toast(`${r.name}を固定費から消しました`);
  render();
}

// 固定費を目標予算に移す（例：外食がだいたい決まっていたけれど、おさえる目標にしたい）
async function moveFixedToBudget() {
  const r = state.recurring.find((x) => x.id === fixedEdit.id);
  if (!r) return;
  closeFixedDialog();
  const ok = await confirmDialog({
    title: `${r.name}を目標予算に移しますか？`,
    message: `固定費から外して、${r.category}の目標予算に ${formatYen(r.amount)} を足します。これからは自動で記録しません。`,
    ok: '移す',
  });
  if (!ok) return;
  await saveRules(state.recurring.filter((x) => x.id !== r.id));
  const next = { ...state.budgets, [r.category]: (state.budgets[r.category] || 0) + r.amount };
  state.budgets = cleanBudgets(next);
  await db.setMeta('budgets', state.budgets);
  toast(`${r.name}を目標予算（${r.category}）に移しました`);
  render();
}

const ruleTotal = () => state.recurring.reduce((a, r) => a + r.amount, 0);

function renderBudgetForm() {
  const cats = [...state.categories.expense];
  for (const c of Object.keys(state.budgets)) if (!cats.includes(c)) cats.push(c);
  $('#budget-inputs').replaceChildren(...cats.map((c, i) => {
    const input = h('input', {
      id: `budget-in-${i}`, inputmode: 'numeric', pattern: '[0-9]*', placeholder: 'なし',
      'data-cat': c, 'aria-label': `${c}の月の予算（円）`, enterkeyhint: 'next',
    });
    input.value = state.budgets[c] ? String(state.budgets[c]) : '';
    input.addEventListener('input', updateBudgetFormTotal);
    return h('li', {},
      h('div', { class: 'binput' },
        categoryBadge(c, 'expense'),
        h('label', { for: `budget-in-${i}` }, c,
          h('button', { type: 'button', class: 'to-fixed', text: '固定費へ', onclick: () => openFixedDialog(null, { name: c, category: c, amount: parseAmount(input.value) || '', fromBudget: c }) })),
        h('span', { class: 'yen-in' }, h('span', { text: '¥' }), input)));
  }));
  updateBudgetFormTotal();
}

function updateBudgetFormTotal() {
  const total = $$('#budget-inputs input').reduce((sum, el) => sum + (parseAmount(el.value) || 0), 0);
  $('#budget-form-total').textContent = formatYen(total);
  const income = planFor(state.month).income.amount;
  const el = $('#budget-form-save');
  if (income > 0) {
    const save = income - ruleTotal() - total;
    el.textContent = `収入 ${formatYen(income)} − 固定費 ${formatYen(ruleTotal())} − 目標予算 ${formatYen(total)} ＝ 貯金 ${save < 0 ? `−${formatYen(-save)}` : formatYen(save)}`;
    el.classList.toggle('neg', save < 0);
  } else {
    el.textContent = '';
  }
}

async function saveBudgets(ev) {
  ev.preventDefault();
  const next = {};
  for (const el of $$('#budget-inputs input')) {
    if (!el.value.trim()) continue;
    const v = parseAmount(el.value);
    if (v == null) { toast(`${el.dataset.cat}の金額を数字で入れてください`); el.focus(); return; }
    next[el.dataset.cat] = v;
  }
  const clean = cleanBudgets(next);
  await db.setMeta('budgets', clean);
  state.budgets = clean;
  state.budgetEditing = false;
  toast(Object.keys(clean).length ? '目標予算を保存しました' : '目標予算をすべて外しました');
  render();
}

// おすすめ予算をワンタップで入れる（すでに予算があるときは確かめてから置き換える）
async function applyPreset() {
  const p = applyPresetBudgets(state.categories.expense, PRESET_BUDGETS);
  if (Object.keys(state.budgets).length) {
    const ok = await confirmDialog({
      title: 'いまの予算を置き換えますか？',
      message: `おすすめ予算（${Object.keys(p.budgets).length}カテゴリ、月${formatYen(p.total)}）に入れ替えます。あとから「編集」で変えられます。`,
      ok: '置き換える',
    });
    if (!ok) return;
  }
  if (p.expense.length !== state.categories.expense.length) {
    state.categories.expense = p.expense;
    await db.setMeta('categories', state.categories);
  }
  await db.setMeta('budgets', p.budgets);
  state.budgets = p.budgets;
  state.budgetEditing = false;
  setType(state.type);
  toast(`おすすめ予算を入れました（月${formatYen(p.total)}）`);
  render();
  window.scrollTo(0, 0);
}

// 編集画面の入力欄にだけ入れる（保存はまだしない）
function fillPresetInputs() {
  for (const el of $$('#budget-inputs input')) {
    const v = PRESET_BUDGETS[el.dataset.cat];
    el.value = v ? String(v) : '';
  }
  updateBudgetFormTotal();
  toast('おすすめの金額を入れました。「保存する」で決まります');
}

function renderPresetNotes() {
  const p = applyPresetBudgets(state.categories.expense, PRESET_BUDGETS);
  for (const el of $$('[data-preset-note]')) el.textContent = `${Object.keys(p.budgets).length}カテゴリ・合計 月${formatYen(p.total)}`;
}

function editBudgets(on) {
  state.budgetEditing = on;
  render();
  if (on) window.scrollTo(0, 0);
}

// ---------- 履歴 ----------
function renderMonthLabels() {
  for (const el of $$('.month-label')) el.textContent = monthLabel(state.month);
}

function renderHistory() {
  const q = $('#history-search').value.trim();
  $('#hist-strip').hidden = Boolean(q);
  $('#search-summary').hidden = !q;
  for (const b of $$('#view-history .month-nav')) b.style.visibility = q ? 'hidden' : '';
  if (q) {
    const found = searchEntries(state.entries, q);
    const out = found.filter((e) => e.type === 'expense').reduce((a, e) => a + e.amount, 0);
    $('#search-summary').textContent = found.length
      ? `${found.length}件見つかりました（すべての月から）${out ? `・支出の合計 ${formatYen(out)}` : ''}`
      : '見つかりませんでした。ほかの言葉や金額で探してみてください';
    $('#history-list').replaceChildren(...groupByDate(found).map(({ date, items }) => h('div', { class: 'day' },
      h('div', { class: 'day-head' }, h('span', { text: `${date.slice(0, 4)}年 ${dayLabel(date)}` })),
      h('ul', { class: 'list card' }, ...items.map((e) => entryRow(e))))));
    return;
  }
  const s = summarize(state.entries, state.month);
  $('#hist-income').textContent = formatYen(s.income);
  $('#hist-expense').textContent = formatYen(s.expense);
  const bal = $('#hist-balance');
  bal.textContent = signed(s.balance);
  bal.className = s.balance > 0 ? 'pos' : '';

  const list = $('#history-list');
  const items = state.entries.filter((e) => monthOf(e.date) === state.month);
  if (!items.length) {
    list.replaceChildren(h('p', { class: 'empty', text: 'この月の記録はまだありません' }));
    return;
  }
  list.replaceChildren(...groupByDate(items).map(({ date, items: dayItems }) => {
    const out = dayItems.filter((e) => e.type === 'expense').reduce((sum, e) => sum + e.amount, 0);
    return h('div', { class: 'day' },
      h('div', { class: 'day-head' },
        h('span', { text: dayLabel(date) }),
        h('span', { text: out ? `支出 ${formatYen(out)}` : '' })),
      h('ul', { class: 'list card' }, ...dayItems.map((e) => entryRow(e))));
  }));
}

// ---------- 集計 ----------
const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function renderDonut(rows, total) {
  const svg = $('#donut');
  const r = 48;
  const c = 2 * Math.PI * r;
  const parts = [svgEl('circle', { cx: 60, cy: 60, r, class: 'track' })];
  let offset = 0;
  const gap = rows.length > 1 ? 1.6 : 0;
  for (const row of rows) {
    const len = total ? (row.amount / total) * c : 0;
    const seg = Math.max(0, len - gap);
    parts.push(svgEl('circle', {
      cx: 60, cy: 60, r,
      stroke: categoryStyle(row.category, 'expense').color,
      'stroke-dasharray': `${seg} ${c - seg}`,
      'stroke-dashoffset': -offset,
      'stroke-linecap': rows.length > 1 ? 'butt' : 'round',
    }));
    offset += len;
  }
  svg.replaceChildren(...parts);
}

function renderBreakdown(el, rows, total, type) {
  if (!rows.length) {
    el.replaceChildren(h('li', {}, h('p', { class: 'empty', text: 'この月の記録はまだありません' })));
    return;
  }
  el.replaceChildren(...rows.map(({ category, amount }) => {
    const pct = total ? Math.round((amount / total) * 100) : 0;
    const fill = h('span');
    fill.style.width = `${total ? (amount / total) * 100 : 0}%`;
    const share = h('span', { class: 'share' }, fill);
    share.style.setProperty('--c', categoryStyle(category, type).color);
    return h('li', {},
      h('div', { class: 'row' },
        categoryBadge(category, type),
        h('span', { class: 'row-main' },
          h('span', { class: 'row-title', text: category }),
          h('span', { class: 'row-sub', text: `${pct}%` })),
        h('span', { class: 'row-side' },
          h('span', { class: `row-amt ${type === 'income' ? 'pos' : ''}`, text: formatYen(amount) }),
          share)));
  }));
}

function renderDaily() {
  const days = dailyExpense(state.entries, state.month);
  const max = Math.max(...days, 0);
  const today = todayISO();
  const isThisMonth = monthOf(today) === state.month;
  const todayIdx = Number(today.slice(8, 10)) - 1;
  $('#daily-chart').replaceChildren(...days.map((v, i) => {
    const b = h('span', { class: 'b' });
    b.style.height = `${max ? Math.max(1.5, (v / max) * 100) : 1.5}%`;
    return h('span', {
      class: `col${isThisMonth && i === todayIdx ? ' today' : ''}`,
      title: `${i + 1}日 ${formatYen(v)}`,
    }, b);
  }));
  const n = days.length;
  $('#daily-axis').replaceChildren(...[1, 10, 20, n].map((d) => h('span', { text: `${d}日` })));
  const spentDays = days.filter((v) => v > 0).length;
  const busiest = days.indexOf(max);
  $('#daily-note').textContent = max
    ? `いちばん使った日は${busiest + 1}日（${formatYen(max)}）。支出があった日は${spentDays}日です。`
    : 'この月の支出はまだありません。';
}

function renderTrend() {
  const rows = monthlyTrend(state.entries, state.month, 6);
  const max = Math.max(...rows.flatMap((r) => [r.income, r.expense]), 0);
  const pctOf = (v) => `${max ? Math.max(1.5, (v / max) * 100) : 1.5}%`;
  $('#trend-chart').replaceChildren(...rows.map((r) => {
    const bi = h('span', { class: 'b in', title: `収入 ${formatYen(r.income)}` });
    const bo = h('span', { class: 'b out', title: `支出 ${formatYen(r.expense)}` });
    bi.style.height = pctOf(r.income);
    bo.style.height = pctOf(r.expense);
    return h('span', { class: `col${r.month === state.month ? ' cur' : ''}` },
      h('span', { class: 'pair' }, bi, bo),
      h('span', { class: 'm', text: `${Number(r.month.slice(5))}月` }));
  }));
}

function renderSummary() {
  const s = summarize(state.entries, state.month);
  $('#sum-income').textContent = formatYen(s.income);
  setMoney($('#sum-expense'), formatYen(s.expense));
  const bal = $('#sum-balance');
  bal.textContent = signed(s.balance);
  bal.className = s.balance > 0 ? 'pos' : '';
  renderDonut(s.expenseByCategory, s.expense);
  renderBreakdown($('#expense-breakdown'), s.expenseByCategory, s.expense, 'expense');
  renderBreakdown($('#income-breakdown'), s.incomeByCategory, s.income, 'income');
  renderDaily();
  renderTrend();
}

// ---------- 設定・カテゴリ ----------
function renderCategories() {
  const seg = $('#view-settings .segmented');
  for (const b of $$('[data-cat-type]')) b.setAttribute('aria-checked', String(b.dataset.catType === state.catType));
  setSegment(seg, state.catType === 'income');
  const cats = state.categories[state.catType];
  $('#category-list').replaceChildren(...cats.map((c, i) => h('li', {},
    h('div', { class: 'row' },
      categoryBadge(c, state.catType),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title', text: c })),
      h('span', { class: 'cat-actions' },
        h('button', { type: 'button', 'aria-label': `${c}を上へ`, disabled: i === 0, onclick: () => moveCategory(i, -1) },
          (() => { const s = iconSvg(''); s.append(svgEl('path', { d: 'M12 19V5' }), svgEl('path', { d: 'M6 11l6-6 6 6' })); return s; })()),
        h('button', { type: 'button', class: 'del', 'aria-label': `${c}を削除`, onclick: () => removeCategory(c) },
          (() => { const s = iconSvg(''); s.append(svgEl('path', { d: 'M6 6l12 12' }), svgEl('path', { d: 'M18 6 6 18' })); return s; })())))))); 
}

async function saveCategories() {
  await db.setMeta('categories', state.categories);
  setType(state.type);
  renderCategories();
}

async function moveCategory(i, d) {
  const arr = state.categories[state.catType];
  const j = i + d;
  if (j < 0 || j >= arr.length) return;
  [arr[i], arr[j]] = [arr[j], arr[i]];
  await saveCategories();
}

async function removeCategory(c) {
  const arr = state.categories[state.catType];
  if (arr.length <= 1) { toast('カテゴリは最低1つ必要です'); return; }
  const used = state.entries.filter((e) => e.type === state.catType && e.category === c).length;
  const ok = await confirmDialog({
    title: `「${c}」を外しますか？`,
    message: [used ? `すでにある${used}件の記録はそのまま残ります。` : '', state.catType === 'expense' && state.budgets[c] ? 'このカテゴリの予算も外れます。' : ''].filter(Boolean).join('\n'),
    ok: '外す',
    danger: true,
  });
  if (!ok) return;
  state.categories[state.catType] = arr.filter((x) => x !== c);
  if (state.catType === 'expense' && state.budgets[c]) {
    const rest = { ...state.budgets };
    delete rest[c];
    state.budgets = rest;
    await db.setMeta('budgets', rest);
  }
  await saveCategories();
}

async function addCategory(ev) {
  ev.preventDefault();
  const input = $('#new-category');
  const name = input.value.trim().slice(0, 40);
  if (!name) return;
  const arr = state.categories[state.catType];
  if (arr.includes(name)) { toast('同じ名前のカテゴリがあります'); return; }
  arr.push(name);
  input.value = '';
  await saveCategories();
  toast(`「${name}」を追加しました`);
}

// ---------- バックアップ ----------
function askPassphrase({ title, desc, confirmTwice }) {
  const dlg = $('#pass-dialog');
  $('#pass-title').textContent = title;
  $('#pass-desc').textContent = desc;
  $('#pass2-wrap').hidden = !confirmTwice;
  $('#pass1').value = '';
  $('#pass2').value = '';
  $('#pass1').autocomplete = confirmTwice ? 'new-password' : 'current-password';
  $('#pass-error').textContent = '';
  return new Promise((resolve) => {
    const done = (v) => { cleanup(); if (dlg.open) dlg.close(); resolve(v); };
    const onOk = (ev) => {
      ev.preventDefault();
      const p1 = $('#pass1').value;
      if (p1.length < 8) { $('#pass-error').textContent = 'パスワードは8文字以上にしてください'; return; }
      if (confirmTwice && p1 !== $('#pass2').value) { $('#pass-error').textContent = '2回の入力が一致しません'; return; }
      done(p1);
    };
    const onCancel = () => done(null);
    const onEsc = (ev) => { ev.preventDefault(); done(null); };
    function cleanup() {
      $('#pass-form').removeEventListener('submit', onOk);
      $('#pass-cancel').removeEventListener('click', onCancel);
      dlg.removeEventListener('cancel', onEsc);
    }
    $('#pass-form').addEventListener('submit', onOk);
    $('#pass-cancel').addEventListener('click', onCancel);
    dlg.addEventListener('cancel', onEsc);
    dlg.showModal();
    $('#pass1').focus();
  });
}

// ファイルを保存する（iPhoneは共有メニュー、パソコンはダウンロード）。やめたときは false
async function saveFile(file) {
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return true;
    } catch (e) {
      if (e && e.name === 'AbortError') return false;
      // 作るのに時間がかかると、iPhoneはもう一度タップしないと共有の画面を開かない
      if (e && e.name === 'NotAllowedError') {
        toast(`${file.name} ができました`, { label: '保存する', run: () => { navigator.share({ files: [file], title: file.name }).catch(() => {}); } });
        return false;
      }
    }
  }
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
}

async function exportCsv() {
  const text = monthCsv(state.entries, state.month, state.budgets);
  const file = new File([text], csvFileName(state.month), { type: 'text/csv' });
  if (await saveFile(file)) toast(`${monthLabel(state.month)}のCSVを書き出しました`);
}

// 月のレポートをPDFにする（印刷の画面は使わない。iPhoneのホーム画面のアプリでも動く）
async function exportPdf() {
  const btn = $('#pdf-btn');
  btn.disabled = true;
  try {
    const month = state.month;
    const s = summarize(state.entries, month);
    const plan = planFor(month);
    const v = plan.variable;
    const list = state.entries
      .filter((e) => monthOf(e.date) === month)
      .sort((x, y) => x.date.localeCompare(y.date) || (x.createdAt || 0) - (y.createdAt || 0));
    const rows = new Map(v.rows.map((r) => [r.category, r]));
    const fixedCats = new Set(state.recurring.map((r) => r.category));
    const catRows = [];
    const over = [];
    for (const r of s.expenseByCategory) {
      const lim = rows.get(r.category);
      const pct = s.expense ? `${Math.round((r.amount / s.expense) * 100)}%` : '';
      if (lim && lim.left < 0) over.push(catRows.length);
      catRows.push([r.category, formatYen(r.amount), pct,
        lim ? formatYen(lim.limit) : fixedCats.has(r.category) ? '固定費' : '—',
        lim ? (lim.left >= 0 ? formatYen(lim.left) : `${formatYen(-lim.left)} 超過`) : '—']);
    }
    for (const r of v.rows) {
      if (!s.expenseByCategory.some((x) => x.category === r.category)) catRows.push([r.category, formatYen(0), '0%', formatYen(r.limit), formatYen(r.left)]);
    }
    const yen = (n) => (n < 0 ? `−${formatYen(-n)}` : formatYen(n));
    const doc = {
      title: `家計簿 ${monthLabel(month)}`,
      sub: `${new Date().toLocaleDateString('ja-JP')} 作成 ・ 記録 ${s.count}件`,
      totals: [['収入', formatYen(s.income)], ['支出', formatYen(s.expense)], ['収支', signed(s.balance)]],
      sections: [
        {
          title: '3つのお金', head: ['', '金額', '収入に対する割合'], align: ['l', 'r', 'r'], widths: [3, 2, 2],
          rows: plan.income.amount > 0 || plan.fixed.total ? [
            ['固定費（手が出せない）', formatYen(plan.fixed.total), pctOf(plan.fixed.total, plan.income.amount)],
            ['目標予算（おさえる）', plan.hasBudgets ? formatYen(v.fullLimit) : '—', plan.hasBudgets ? pctOf(v.fullLimit, plan.income.amount) : ''],
            ['目標予算で使った', formatYen(v.spent), ''],
            ['貯金（残す）', plan.hasBudgets && plan.income.amount > 0 ? yen(plan.savingsNow) : '—', plan.hasBudgets ? pctOf(plan.savingsNow, plan.income.amount) : ''],
          ] : [],
          empty: '月収か収入を入れると表示します。',
        },
        { title: 'カテゴリ別の支出', head: ['カテゴリ', '金額', '割合', '目標予算', '残り'], align: ['l', 'r', 'r', 'r', 'r'], widths: [3, 2, 1.2, 2, 2.2], rows: catRows, over, empty: 'この月の支出はありません。' },
        ...(s.incomeByCategory.length ? [{ title: '収入', head: ['カテゴリ', '金額'], align: ['l', 'r'], widths: [3, 2], rows: s.incomeByCategory.map((r) => [r.category, formatYen(r.amount)]) }] : []),
        {
          title: '明細', head: ['日付', 'カテゴリ', '種類', '金額', 'メモ'], align: ['l', 'l', 'l', 'r', 'l'], widths: [1.6, 2, 1, 1.8, 3.6],
          rows: list.map((e) => [dayLabel(e.date), e.category, e.type === 'income' ? '収入' : e.recurringId ? '固定費' : '支出', amountText(e), e.memo || '']),
          empty: 'この月の記録はありません。',
        },
      ],
      foot: '家計簿アプリで作成（データはこの端末の中だけで作りました）',
    };
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const pdf = buildPdf(renderReportPages(doc));
    const file = new File([pdf], `kakeibo-${month}.pdf`, { type: 'application/pdf' });
    if (await saveFile(file)) toast(`${monthLabel(month)}のPDFを作りました`);
  } catch (e) {
    toast(`PDFを作れませんでした：${e.message || e}`);
  } finally {
    btn.disabled = false;
  }
}

async function exportBackup() {
  if (!state.entries.length) {
    const ok = await confirmDialog({ title: '記録がまだありません', message: 'それでも書き出しますか？', ok: '書き出す' });
    if (!ok) return;
  }
  const pass = await askPassphrase({
    title: 'バックアップを書き出す',
    desc: 'このパスワードで暗号化します。忘れると誰にも戻せないので、パスワード管理アプリなどに控えてください。',
    confirmTwice: true,
  });
  if (!pass) return;
  const btn = $('#export-btn');
  btn.disabled = true;
  btn.textContent = '暗号化しています…';
  try {
    const text = await encryptBackup({
      app: 'kakeibo',
      appVersion: APP_VERSION,
      exportedAt: new Date().toISOString(),
      entries: state.entries,
      categories: state.categories,
      budgets: state.budgets,
      profile: state.profile,
      recurring: state.recurring,
    }, pass);
    const name = `kakeibo-backup-${todayISO()}.json`;
    const file = new File([text], name, { type: 'application/json' });
    if (!(await saveFile(file))) { toast('書き出しをやめました'); return; }
    await db.setMeta('lastBackup', Date.now());
    toast('バックアップのファイルを書き出しました');
    render();
  } catch (e) {
    toast(`書き出せませんでした：${e.message || e}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'ファイルに書き出す';
  }
}

async function importBackup(file) {
  if (!file) return;
  if (file.size > 50 * 1024 * 1024) { toast('ファイルが大きすぎます'); return; }
  await importBackupText(await file.text(), '');
}

async function importBackupText(text, label) {
  const pass = await askPassphrase({
    title: 'バックアップから戻す',
    desc: label ? `${label}を開きます。バックアップを作ったときのパスワードを入れてください。` : '書き出したときのパスワードを入れてください。',
    confirmTwice: false,
  });
  if (!pass) return;
  let data;
  try {
    data = validateBackupData(await decryptBackup(text, pass));
  } catch (e) {
    toast(e.message || String(e));
    return;
  }
  const ok = await confirmDialog({
    title: 'いまの記録を置き換えますか？',
    message: `バックアップの${data.entries.length}件で、いまの${state.entries.length}件をすべて置き換えます。`,
    ok: '置き換える',
    danger: true,
  });
  if (!ok) return;
  const profile = data.profile !== undefined ? cleanProfile(data.profile) : undefined;
  const recurring = data.recurring !== undefined ? cleanRecurring(data.recurring) : undefined;
  // 古いバックアップの予算は固定費の分を含むので、目標予算だけにする
  if (data.budgetMode !== 'targets') data.budgets = toTargetBudgets(data.budgets, recurring || state.recurring);
  const quick = data.quick !== undefined ? cleanQuick(data.quick) : undefined;
  const goals = data.goals !== undefined ? cleanGoals(data.goals) : undefined;
  await db.replaceAll(data.entries, data.categories, data.budgets, { profile, recurring, quick, goals, budgetMode: 'targets' });
  state.entries = data.entries;
  state.categories = data.categories;
  state.budgets = data.budgets;
  if (profile) state.profile = profile;
  if (recurring) state.recurring = recurring;
  if (quick) state.quick = quick;
  if (goals) state.goals = goals;
  resetForm();
  toast(`${data.entries.length}件の記録を戻しました`);
  render();
}

async function renderBackupInfo() {
  let manual;
  try { manual = await db.getMeta('lastBackup'); } catch { manual = null; }
  $('#last-backup').textContent = manual
    ? new Date(manual).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' })
    : 'まだありません';
  // Googleドライブの毎日のバックアップが動いていれば、書き出しのお知らせは出さない。
  // ドライブが14日以上うまくいっていないときだけ、お知らせを出す。
  const driveOn = driveConfigured() && drive.settings.connected && drive.settings.auto !== false;
  const last = Math.max(manual || 0, driveOn ? drive.settings.lastBackupAt || 0 : 0) || null;
  const banner = $('#backup-banner');
  const days = last ? Math.floor((Date.now() - last) / 86400000) : null;
  const need = state.entries.length > 0 && (days == null || days >= BACKUP_REMIND_DAYS)
    && !(driveOn && drive.settings.needsReconnect);
  banner.hidden = !need;
  if (need) {
    $('#backup-banner-text').textContent = days == null
      ? 'まだバックアップがありません。'
      : `最後のバックアップから${days}日たちました。`;
  }
}

async function renderStorageStatus() {
  const el = $('#storage-status');
  if (!navigator.storage || !navigator.storage.persisted) { el.textContent = ''; return; }
  try {
    const persisted = await navigator.storage.persisted();
    el.textContent = persisted
      ? 'このブラウザはデータを消さずに残す設定になっています。'
      : 'ホーム画面に追加して使うと、データが消されにくくなります。';
  } catch { el.textContent = ''; }
}

// ---------- よく使う記録 ----------
async function saveQuick() { await db.setMeta('quick', state.quick); }

async function addQuick(entry) {
  if (state.quick.some((q) => sameQuick(q, entry))) { toast('もう「よく使う」に入っています'); return; }
  if (state.quick.length >= MAX_QUICK) { toast(`「よく使う」は${MAX_QUICK}個までです。いらないものを長押しして外してください`); return; }
  state.quick = cleanQuick([...state.quick, { id: newId().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || `q${Date.now()}`, type: entry.type, category: entry.category, amount: entry.amount, memo: entry.memo || '' }]);
  await saveQuick();
  renderQuick();
  toast(`「${quickLabel(entry)} ${formatYen(entry.amount)}」をよく使うに入れました。記録の画面からワンタップで記録できます`);
}

// ワンタップで今日の記録にする（すぐ取り消せる）
async function useQuick(q) {
  const now = Date.now();
  const entry = { id: newId(), type: q.type, amount: q.amount, date: todayISO(), category: q.category, memo: q.memo, createdAt: now, updatedAt: now };
  await db.putEntry(entry);
  state.entries.push(entry);
  render();
  toast(`${quickLabel(q)} ${amountText(entry)} を記録しました`, {
    label: '取り消す',
    run: async () => {
      await db.deleteEntry(entry.id);
      state.entries = state.entries.filter((e) => e.id !== entry.id);
      render();
      toast('取り消しました');
    },
  });
}

async function removeQuick(q) {
  const ok = await confirmDialog({ title: `「${quickLabel(q)}」をよく使うから外しますか？`, message: 'これまでの記録はそのまま残ります。', ok: '外す' });
  if (!ok) return;
  state.quick = state.quick.filter((x) => x.id !== q.id);
  await saveQuick();
  renderQuick();
}

function renderQuick() {
  const wrap = $('#quick-wrap');
  const editing = Boolean(state.editingId);
  wrap.hidden = editing || (!state.quick.length && !state.entries.length);
  $('#quick-hint').textContent = state.quick.length ? 'タップで今日の記録・長押しで外す' : '記録を長押しすると、ここに入れられます';
  $('#quick-list').replaceChildren(...state.quick.map((q) => {
    const chip = h('button', { type: 'button', class: 'quick-chip', 'aria-label': `${quickLabel(q)} ${formatYen(q.amount)}を今日の記録にする` },
      categoryBadge(q.category, q.type), h('span', { text: quickLabel(q) }), h('span', { class: 'amt', text: formatYen(q.amount) }));
    chip.style.setProperty('--c', categoryStyle(q.category, q.type).color);
    let timer = null;
    let long = false;
    chip.addEventListener('pointerdown', () => { long = false; timer = setTimeout(() => { long = true; timer = null; removeQuick(q); }, 550); });
    const stop = () => { if (timer) { clearTimeout(timer); timer = null; } };
    chip.addEventListener('pointerup', stop);
    chip.addEventListener('pointercancel', stop);
    chip.addEventListener('pointermove', (ev) => { if (Math.abs(ev.movementX || 0) + Math.abs(ev.movementY || 0) > 6) stop(); });
    chip.addEventListener('contextmenu', (ev) => ev.preventDefault());
    chip.addEventListener('click', (ev) => { if (long) { ev.preventDefault(); long = false; return; } useQuick(q); });
    return chip;
  }));
}

// ---------- 貯金の目標 ----------
async function saveGoals() { await db.setMeta('goals', state.goals); }
const goalEdit = { id: null };

function goalSubText(g, st) {
  if (st.done) return ['目標に届きました', 'done'];
  if (st.overdue) return [`期日（${dayLabel(g.due)}）を過ぎました・あと ${formatYen(st.left)}`, 'warn'];
  if (g.due) return [`あと ${formatYen(st.left)}・${g.due.slice(0, 4)}年${dayLabel(g.due)}まで・月 ${formatYen(st.perMonth)} ずつ（あと${st.monthsLeft}回）`, ''];
  return [`あと ${formatYen(st.left)}`, ''];
}

function goalBar(st) {
  const fill = h('span');
  fill.style.width = `${Math.round(st.ratio * 100)}%`;
  return h('span', { class: 'goal-bar', 'aria-hidden': 'true' }, fill);
}

function renderGoals() {
  const today = todayISO();
  // ホームの小さいカード（2つまで）
  const home = $('#home-goals');
  home.hidden = !state.goals.length;
  $('#home-goals-list').replaceChildren(...state.goals.slice(0, 2).map((g) => {
    const st = goalStatus(g, today);
    const [sub, cls] = goalSubText(g, st);
    return h('span', { class: 'goal-line' }, h('b', { text: g.name }), h('span', { text: `${formatYen(g.saved)} / ${formatYen(g.target)}` }), goalBar(st), h('span', { class: `goal-sub ${cls}`, text: sub }));
  }));
  // 予算の画面
  const list = $('#goals-list');
  if (!state.goals.length) {
    list.replaceChildren(h('p', { class: 'empty', text: '旅行や引っ越しなど、貯めたいお金の目標を入れると、あといくら・月にいくら貯めればよいかがわかります' }));
    return;
  }
  list.replaceChildren(...state.goals.map((g) => {
    const st = goalStatus(g, today);
    const [sub, cls] = goalSubText(g, st);
    return h('div', { class: 'card goal-card' },
      h('div', { class: 'goal-top' }, h('b', { text: g.name }), h('span', { class: 'goal-amt', text: `${formatYen(g.saved)} / ${formatYen(g.target)}（${Math.round(st.ratio * 100)}%）` })),
      goalBar(st),
      h('p', { class: `goal-sub ${cls}`, text: sub }),
      h('div', { class: 'goal-actions' },
        h('button', { type: 'button', class: 'btn primary', text: '＋ 入れた', onclick: () => openGoalMove(g.id) }),
        h('button', { type: 'button', class: 'btn ghost', text: '直す', onclick: () => openGoalDialog(g.id) })));
  }));
}

function openGoalDialog(id = null) {
  const g = id ? state.goals.find((x) => x.id === id) : null;
  goalEdit.id = g ? g.id : null;
  $('#goal-title').textContent = g ? '目標を直す' : '貯金の目標を追加';
  $('#gd-name').value = g ? g.name : '';
  $('#gd-target').value = g ? String(g.target) : '';
  $('#gd-saved').value = g ? String(g.saved) : '';
  $('#gd-due').value = g ? g.due : '';
  $('#gd-error').textContent = '';
  $('#gd-delete').hidden = !g;
  $('#goal-dialog').showModal();
}

async function saveGoal(ev) {
  ev.preventDefault();
  const target = parseAmount($('#gd-target').value);
  const savedRaw = $('#gd-saved').value.trim();
  const saved = !savedRaw || /^[0０]+$/.test(savedRaw) ? 0 : parseAmount(savedRaw);
  if (!target || target < 1) { $('#gd-error').textContent = '目標の金額を数字で入れてください'; return; }
  if (saved == null || saved < 0) { $('#gd-error').textContent = 'いま貯まっている額は数字で入れてください'; return; }
  const old = state.goals.find((x) => x.id === goalEdit.id);
  const g = { ...(old || { log: [] }), id: old ? old.id : `g${Date.now().toString(36)}`, name: $('#gd-name').value.trim() || '目標', target, saved, due: $('#gd-due').value || '' };
  state.goals = cleanGoals(old ? state.goals.map((x) => (x.id === g.id ? g : x)) : [...state.goals, g]);
  await saveGoals();
  $('#goal-dialog').close();
  renderGoals();
  toast(old ? '目標を保存しました' : `「${g.name}」の目標を追加しました`);
}

async function deleteGoal() {
  const g = state.goals.find((x) => x.id === goalEdit.id);
  if (!g) return;
  $('#goal-dialog').close();
  const ok = await confirmDialog({ title: `「${g.name}」の目標を消しますか？`, message: '目標と、入れた・引き出したの記録が消えます。支出の記録には関係ありません。', ok: '消す', danger: true });
  if (!ok) return;
  state.goals = state.goals.filter((x) => x.id !== g.id);
  await saveGoals();
  renderGoals();
  toast('目標を消しました');
}

const goalMove = { id: null };
function openGoalMove(id) {
  const g = state.goals.find((x) => x.id === id);
  if (!g) return;
  goalMove.id = id;
  $('#gm-title').textContent = `「${g.name}」に入れた・引き出した`;
  $('#gm-amount').value = '';
  $('#gm-error').textContent = '';
  $('#goal-move-dialog').showModal();
}

async function moveGoal(sign) {
  const g = state.goals.find((x) => x.id === goalMove.id);
  const n = parseAmount($('#gm-amount').value);
  if (!g) return;
  if (!n || n < 1) { $('#gm-error').textContent = '金額を数字で入れてください'; return; }
  const amount = sign * n;
  const saved = Math.max(0, g.saved + amount);
  const updated = { ...g, saved, log: [...g.log, { date: todayISO(), amount }] };
  state.goals = cleanGoals(state.goals.map((x) => (x.id === g.id ? updated : x)));
  await saveGoals();
  $('#goal-move-dialog').close();
  renderGoals();
  const st = goalStatus(updated, todayISO());
  toast(st.done ? `「${g.name}」の目標に届きました！` : `「${g.name}」：${formatYen(saved)}（あと ${formatYen(st.left)}）`);
}

// ---------- レシートの読み取り（AI） ----------
// キーは会社ごとに別に保存する（このiPhoneの中だけ。バックアップには入れない）
const AI_META = { anthropic: 'aiKey', gemini: 'aiKeyGemini' };
const ai = { provider: 'anthropic', keys: { anthropic: '', gemini: '' }, items: [], total: 0 };
const aiKey = () => ai.keys[ai.provider] || '';

async function loadAiKey() {
  try {
    ai.provider = (await db.getMeta('aiProvider')) === 'gemini' ? 'gemini' : 'anthropic';
    for (const [p, k] of Object.entries(AI_META)) ai.keys[p] = (await db.getMeta(k)) || '';
  } catch { /* なくても使える */ }
  renderAi();
}

const AI_NOTES = {
  anthropic: 'キーを入れると、記録の画面に「レシート」ボタンが出ます。撮った写真は読み取りのためにAnthropic（Claude）に送られます。料金は自分のAPIの残高から、1枚あたり数円〜10円ほどです（目安）。キーはconsole.anthropic.comで作れます。',
  gemini: 'キーを入れると、記録の画面に「レシート」ボタンが出ます。撮った写真は読み取りのためにGoogle（Gemini）に送られます。キーはGoogle AI Studio（aistudio.google.com）で作れます。無料枠でも使えますが、無料枠では送った内容がGoogleのサービス改善に使われることがあります。',
};

function renderAi() {
  const prov = PROVIDERS[ai.provider];
  const key = aiKey();
  $('#ai-provider').value = ai.provider;
  $('#receipt-btn').hidden = !key;
  $('#ai-key-label').textContent = ai.provider === 'gemini' ? 'Gemini APIキー' : 'Anthropic APIキー';
  $('#ai-state').textContent = key ? `設定ずみ（…${key.slice(-4)}）` : '未設定';
  $('#ai-clear').hidden = !key;
  $('#ai-key').value = '';
  $('#ai-key').placeholder = key ? '新しいキーに変えるときだけ入れる' : prov.keyHint;
  $('#ai-note').textContent = `${AI_NOTES[ai.provider]} キーはこのiPhoneの中だけに保存され、バックアップには入りません。`;
}

async function changeAiProvider() {
  ai.provider = $('#ai-provider').value === 'gemini' ? 'gemini' : 'anthropic';
  await db.setMeta('aiProvider', ai.provider);
  renderAi();
  toast(`${PROVIDERS[ai.provider].label}で読み取ります${aiKey() ? '' : '。キーを入れてください'}`);
}

async function saveAiKey() {
  const prov = PROVIDERS[ai.provider];
  const key = $('#ai-key').value.trim();
  if (!prov.keyRe.test(key)) { toast(`${prov.keyName}を入れてください`); return; }
  await db.setMeta(AI_META[ai.provider], key);
  ai.keys[ai.provider] = key;
  renderAi();
  toast('キーを保存しました。記録の画面に「レシート」ボタンが出ます');
}

async function clearAiKey() {
  const ok = await confirmDialog({ title: `${PROVIDERS[ai.provider].label}のAPIキーを消しますか？`, message: 'このAIでのレシートの読み取りが使えなくなります。記録はそのまま残ります。', ok: '消す', danger: true });
  if (!ok) return;
  await db.setMeta(AI_META[ai.provider], '');
  ai.keys[ai.provider] = '';
  renderAi();
  toast('キーを消しました');
}

function receiptTotalText() {
  const sum = ai.items.filter((it) => it.on).reduce((a, it) => a + it.amount, 0);
  const el = $('#rc-total');
  const diff = ai.total && sum !== ai.total;
  el.textContent = `記録する合計 ${formatYen(sum)}${ai.total ? `（レシートの合計 ${formatYen(ai.total)}）` : ''}${diff ? '・合わないので確かめてください' : ''}`;
  el.classList.toggle('warn', Boolean(diff));
  $('#rc-save').disabled = sum <= 0;
}

function renderReceiptItems() {
  const cats = state.categories.expense;
  $('#rc-items').replaceChildren(...ai.items.map((it, i) => {
    const chk = h('input', { type: 'checkbox', 'aria-label': `${it.name || '品目'}を記録する` });
    chk.checked = it.on;
    const name = h('input', { class: 'rc-name', maxlength: '60', 'aria-label': '品目' });
    name.value = it.name;
    const amt = h('input', { class: 'rc-amt', inputmode: 'numeric', 'aria-label': '金額（円）' });
    amt.value = String(it.amount);
    const sel = h('select', { 'aria-label': 'カテゴリ' }, ...cats.map((c) => h('option', { value: c, text: c })));
    sel.value = cats.includes(it.category) ? it.category : cats[cats.length - 1];
    const row = h('div', { class: `rc-item${it.on ? '' : ' off'}` }, chk, name, amt, sel);
    chk.addEventListener('change', () => { ai.items[i].on = chk.checked; row.classList.toggle('off', !chk.checked); receiptTotalText(); });
    name.addEventListener('input', () => { ai.items[i].name = name.value.trim(); });
    amt.addEventListener('input', () => { const n = parseAmount(amt.value); ai.items[i].amount = n == null ? 0 : n; receiptTotalText(); });
    sel.addEventListener('change', () => { ai.items[i].category = sel.value; });
    return h('li', {}, row);
  }));
  receiptTotalText();
}

async function onReceiptPicked() {
  const file = $('#receipt-file').files[0];
  $('#receipt-file').value = '';
  if (!file || !aiKey()) return;
  const dlg = $('#receipt-dialog');
  $('#receipt-title').textContent = 'レシートを読み取っています…';
  $('#receipt-status').hidden = false;
  $('#receipt-status').textContent = `写真を${PROVIDERS[ai.provider].label}に送って読み取っています。30秒ほどかかることがあります。`;
  $('#receipt-body').hidden = true;
  $('#rc-error').textContent = '';
  $('#rc-save').disabled = true;
  dlg.showModal();
  try {
    const image = await imageToBase64(file);
    const today = todayISO();
    const r = await readReceipt({ provider: ai.provider, apiKey: aiKey(), imageBase64: image, categories: state.categories.expense, today });
    if (!dlg.open) return;
    if (!r.items.length) throw new ReceiptError('レシートの品目が読み取れませんでした。明るいところで、まっすぐ撮ってみてください');
    ai.items = r.items.map((it) => ({ ...it, on: true }));
    ai.total = r.total;
    $('#receipt-title').textContent = r.store ? `${r.store}のレシート` : 'レシートの内容';
    $('#receipt-status').textContent = r.dateRead ? '内容を確かめて、直すところがあれば直してから記録してください。' : '日付が読めなかったので今日にしています。内容を確かめてから記録してください。';
    $('#rc-store').value = r.store;
    $('#rc-date').value = r.date;
    $('#rc-byitem').checked = false;
    $('#receipt-body').hidden = false;
    renderReceiptItems();
  } catch (e) {
    $('#receipt-title').textContent = '読み取れませんでした';
    $('#receipt-status').hidden = true;
    $('#rc-error').textContent = e instanceof ReceiptError ? e.message : `読み取れませんでした：${e.message || e}`;
  }
}

async function saveReceipt(ev) {
  ev.preventDefault();
  const date = $('#rc-date').value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { $('#rc-error').textContent = '日付を入れてください'; return; }
  const items = ai.items.filter((it) => it.on && it.amount > 0);
  if (!items.length) { $('#rc-error').textContent = '記録する品目がありません'; return; }
  const entries = receiptEntries({ store: $('#rc-store').value.trim().slice(0, 40), date, items }, { byItem: $('#rc-byitem').checked, newId });
  for (const e of entries) {
    await db.putEntry(e);
    state.entries.push(e);
  }
  $('#receipt-dialog').close();
  ai.items = [];
  toast(`レシートから${entries.length}件を記録しました（合計 ${formatYen(entries.reduce((a, e) => a + e.amount, 0))}）`);
  render();
}

// ---------- はじめの設定 ----------
const setup = { step: 0, draft: null, error: '' };
const SETUP_LAST = 6;
const newRuleId = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const intOrNull = (v, min, max) => {
  const n = parseAmount(String(v ?? '').trim() === '' ? 'x' : v);
  if (String(v ?? '').trim() === '0') return min <= 0 ? 0 : null;
  return n != null && n >= min && n <= max ? n : null;
};

function openSetup(fromSettings = false) {
  const rent = state.recurring.find((r) => r.kind === 'rent');
  setup.draft = {
    name: state.profile.name || '',
    salary: state.profile.salary ?? '',
    age: state.profile.age ?? '',
    rent: rent ? { id: rent.id, amount: rent.amount, day: rent.day } : { id: null, amount: '', day: 27 },
    fixed: state.recurring.filter((r) => r.kind !== 'rent')
      .map((r) => ({ id: r.id, kind: r.kind, name: r.name, amount: r.amount, category: r.category, day: r.day })),
    makeRecurring: state.recurring.length ? state.recurring.some((r) => r.active) : true,
    makeBudgets: true,
    budgets: null,
  };
  setup.step = fromSettings ? 1 : 0;
  setup.error = '';
  showView('setup');
}

async function skipSetup() {
  state.profile = { ...state.profile, skipped: true };
  await db.setMeta('profile', state.profile);
  showView('home');
}

function fixedList(d) {
  const list = [];
  if (d.rent.amount > 0) list.push({ id: d.rent.id, kind: 'rent', name: '家賃', amount: d.rent.amount, category: '住居', day: d.rent.day });
  for (const f of d.fixed) if (f.amount > 0) list.push({ ...f, kind: f.kind === 'sub' ? 'sub' : 'fixed' });
  return list;
}

// いまの画面の入力を読む。正しくなければエラーの文を返す
function collectStep() {
  const d = setup.draft;
  const val = (id) => { const el = $(id); return el ? el.value : ''; };
  const money = (id, label) => {
    const raw = String(val(id)).trim();
    if (!raw) return { v: '' };
    const n = parseAmount(raw);
    return n == null ? { err: `${label}は数字で入れてください` } : { v: n };
  };
  const dayOf = (id) => { const n = intOrNull(val(id), 1, 31); return n == null ? 27 : n; };
  if (setup.step === 1) d.name = String(val('#su-name')).trim().slice(0, 30);
  if (setup.step === 2) { const r = money('#su-salary', '月収'); if (r.err) return r.err; d.salary = r.v; }
  if (setup.step === 3) {
    const raw = String(val('#su-age')).trim();
    if (raw && intOrNull(raw, 0, 120) == null) return '年齢は数字で入れてください';
    d.age = raw ? intOrNull(raw, 0, 120) : '';
  }
  if (setup.step === 4) {
    const r = money('#su-rent', '家賃'); if (r.err) return r.err;
    d.rent = { ...d.rent, amount: r.v, day: dayOf('#su-rent-day') };
  }
  if (setup.step === 5) {
    for (const [i, f] of d.fixed.entries()) {
      f.name = String(val(`#fx-name-${i}`)).trim().slice(0, 40) || '固定費';
      const r = money(`#fx-amount-${i}`, `「${f.name}」の金額`); if (r.err) return r.err;
      f.amount = r.v;
      f.day = dayOf(`#fx-day-${i}`);
      f.category = val(`#fx-cat-${i}`) || f.category || 'その他';
    }
  }
  if (setup.step === 6) {
    d.makeRecurring = Boolean($('#su-recurring') && $('#su-recurring').checked);
    d.makeBudgets = Boolean($('#su-budgets') && $('#su-budgets').checked);
    if (d.budgets) {
      for (const el of $$('#su-budget-list input')) {
        const raw = el.value.trim();
        const n = raw ? parseAmount(raw) : 0;
        if (raw && n == null) return `「${el.dataset.cat}」の予算は数字で入れてください`;
        d.budgets[el.dataset.cat] = n || 0;
      }
    }
  }
  return '';
}

function setupGo(delta) {
  const err = collectStep();
  if (err && delta > 0) { setup.error = err; renderSetup(); return; }
  setup.error = '';
  setup.step = Math.max(0, Math.min(SETUP_LAST, setup.step + delta));
  if (setup.step === SETUP_LAST) {
    const d = setup.draft;
    // いまの目標予算があればそれを、なければ提案を出す
    if (!d.budgets) d.budgets = Object.keys(state.budgets).length ? { ...state.budgets } : suggestBudgets(Number(d.salary) || 0, fixedList(d)).budgets;
  }
  renderSetup();
  window.scrollTo(0, 0);
}

function yenInput(id, value, big = false) {
  const input = h('input', { id, inputmode: 'numeric', placeholder: '0', autocomplete: 'off', enterkeyhint: 'next' });
  input.value = value === '' || value == null ? '' : String(value);
  return h('label', { class: `yen-field${big ? ' big' : ''}`, for: id }, h('span', { text: '¥' }), input);
}

function dayInput(id, value) {
  const input = h('input', { id, inputmode: 'numeric', placeholder: '27', autocomplete: 'off', 'aria-label': '毎月の日' });
  input.value = String(value || 27);
  return input;
}

function categorySelect(id, value) {
  const cats = [...state.categories.expense];
  if (value && !cats.includes(value)) cats.push(value);
  const sel = h('select', { id }, ...cats.map((c) => h('option', { value: c, text: c })));
  sel.value = value || 'その他';
  return sel;
}

function setupStepNodes() {
  const d = setup.draft;
  const salary = Number(d.salary) || 0;
  switch (setup.step) {
    case 0: return [
      h('div', { class: 'setup-hero' },
        h('h1', { text: 'ようこそ' }),
        h('p', { text: 'はじめに、いくつか教えてください。1分ほどで終わります。入れた内容はこのiPhoneの中だけに保存され、どれも空欄のままで進めます。' })),
      h('p', { class: 'setup-lead', text: '名前、手取りの月収、年齢、家賃と毎月の固定費を聞きます。固定費は毎月自動で記録でき、予算の目安も作れます。' }),
    ];
    case 1: {
      const input = h('input', { id: 'su-name', autocomplete: 'nickname', placeholder: '呼んでほしい名前', maxlength: '30' });
      input.value = d.name || '';
      return [h('h1', { text: 'お名前は？' }), h('p', { class: 'setup-lead', text: 'ホーム画面であいさつに使います。' }), input];
    }
    case 2: return [
      h('h1', { text: '手取りの月収は？' }),
      h('p', { class: 'setup-lead', text: '税金や保険料を引いたあと、毎月口座に入る金額です。今月の収入をまだ記録していないとき、ホームの「収入（見込み）」に使います。' }),
      yenInput('su-salary', d.salary, true),
    ];
    case 3: {
      const input = h('input', { id: 'su-age', inputmode: 'numeric', placeholder: '例：30', maxlength: '3' });
      input.value = d.age === '' || d.age == null ? '' : String(d.age);
      return [h('h1', { text: '年齢は？' }), h('p', { class: 'setup-lead', text: 'プロフィールとして残すだけです。空欄のままでもかまいません。' }), input];
    }
    case 4: return [
      h('h1', { text: '家賃は？' }),
      h('p', { class: 'setup-lead', text: '管理費などを含めた毎月の金額と、引き落とされる日です。月末なら31と入れてください（短い月は月末になります）。' }),
      h('label', { class: 'field' }, h('span', { class: 'label', text: '毎月の金額' }), yenInput('su-rent', d.rent.amount, true)),
      h('label', { class: 'field' }, h('span', { class: 'label', text: '毎月の日（1〜31）' }), dayInput('su-rent-day', d.rent.day)),
    ];
    case 5: {
      const items = d.fixed.map((f, i) => h('div', { class: 'card fixed-item' },
        h('div', { class: 'fixed-head' },
          (() => { const el = h('input', { id: `fx-name-${i}`, maxlength: '40', 'aria-label': '名前' }); el.value = f.name || ''; return el; })(),
          h('button', { type: 'button', class: 'icon-del', 'aria-label': `${f.name || '固定費'}を消す`, onclick: () => { collectStep(); d.fixed.splice(i, 1); renderSetup(); } },
            (() => { const sv = iconSvg(''); sv.append(svgEl('path', { d: 'M6 6l12 12' }), svgEl('path', { d: 'M18 6 6 18' })); return sv; })())),
        h('div', { class: 'fixed-grid' },
          h('label', { class: 'field' }, h('span', { class: 'label', text: '金額' }), yenInput(`fx-amount-${i}`, f.amount)),
          h('label', { class: 'field' }, h('span', { class: 'label', text: '毎月の日' }), dayInput(`fx-day-${i}`, f.day)),
          h('label', { class: 'field full' }, h('span', { class: 'label', text: 'カテゴリ' }), categorySelect(`fx-cat-${i}`, f.category)))));
      const add = (name, category, kind = 'fixed') => { collectStep(); d.fixed.push({ id: null, kind, name, amount: '', category, day: 27 }); renderSetup(); };
      return [
        h('h1', { text: 'ほかの固定費は？' }),
        h('p', { class: 'setup-lead', text: '電気・ガス・水道、スマホ、サブスク、分割払いなど、手が出せない毎月のお金です。金額が毎月少し変わるものは、だいたいの金額でかまいません。あとから予算の画面で直せます。' }),
        h('div', { class: 'fixed-list' }, ...items),
        h('div', { class: 'chips' },
          ...FIXED_SUGGESTIONS.filter(([n]) => !d.fixed.some((f) => f.name === n))
            .map(([n, c, k]) => h('button', { type: 'button', class: 'chip', text: `＋ ${n}`, onclick: () => add(n, c, k) })),
          h('button', { type: 'button', class: 'chip', text: '＋ 自分で追加', onclick: () => add('', 'その他') })),
      ];
    }
    default: {
      const list = fixedList(d);
      const budgetInputs = Object.entries(d.budgets || {}).map(([cat, v], i) => {
        const input = h('input', { id: `su-b-${i}`, inputmode: 'numeric', 'data-cat': cat, 'aria-label': `${cat}の目標予算（円）` });
        input.value = v ? String(v) : '';
        input.addEventListener('input', () => updateSetupBuckets());
        return h('li', {}, h('div', { class: 'binput' }, categoryBadge(cat, 'expense'), h('label', { for: `su-b-${i}`, text: cat }),
          h('span', { class: 'yen-in' }, h('span', { text: '¥' }), input)));
      });
      const recurringBox = h('input', { type: 'checkbox', id: 'su-recurring', class: 'switch' });
      recurringBox.checked = d.makeRecurring !== false;
      const budgetBox = h('input', { type: 'checkbox', id: 'su-budgets', class: 'switch' });
      budgetBox.checked = d.makeBudgets !== false;
      const draftWrap = h('ul', { id: 'su-budget-list', class: 'list card budget-draft' }, ...budgetInputs);
      draftWrap.hidden = !budgetBox.checked || !budgetInputs.length;
      budgetBox.addEventListener('change', () => { draftWrap.hidden = !budgetBox.checked || !budgetInputs.length; updateSetupBuckets(); });
      const today = todayISO();
      const thisMonth = list.filter((f) => firstMonthFor(f.day, today) === monthOf(today)).length;
      return [
        h('h1', { text: '毎月のお金を3つに分けます' }),
        h('p', { class: 'setup-lead', text: `手取り ${salary ? formatYen(salary) : '（未入力）'} を、手が出せない固定費・おさえる目標予算・残す貯金に分けます。目標予算の金額は下で直せます。` }),
        h('div', { class: 'card buckets-card su-buckets' }, h('div', { id: 'su-buckets', class: 'buckets' })),
        h('h2', {}, '固定費 ', h('small', { text: `手が出せないお金・${list.length}件` })),
        h('ul', { class: 'card su-fixed' }, ...(list.length
          ? list.map((f) => h('li', {}, h('span', { text: f.name }), h('strong', { text: formatYen(f.amount) })))
          : [h('li', {}, h('span', { class: 'muted', text: 'なし（あとから予算の画面で足せます）' }))])),
        h('h2', {}, '目標予算 ', h('small', { text: 'おさえるお金・こえないようにする上限' })),
        draftWrap,
        h('div', { class: 'card group' },
          h('label', { class: 'check-row', for: 'su-recurring' }, recurringBox,
            h('span', {}, h('b', { text: '固定費を毎月自動で記録する' }),
              h('small', { text: `それぞれの日に、アプリを開いたとき記録します。今月は、まだ日付が来ていない${thisMonth}件だけ記録します（すでに過ぎたものは来月から）。` }))),
          h('label', { class: 'check-row', for: 'su-budgets' }, budgetBox,
            h('span', {}, h('b', { text: '目標予算をこの内容で保存する' }),
              h('small', { text: `貯金に${Math.round(SAVINGS_RATE * 100)}%ほど残るように分けた目安です。${Object.keys(state.budgets).length ? 'いまの目標予算は置き換わります。' : ''}` })))),
      ];
    }
  }
}

// 最後の画面の「3つのお金」を、入力に合わせて描き直す
function updateSetupBuckets() {
  const box = $('#su-buckets');
  const d = setup.draft;
  if (!box || !d) return;
  const salary = Number(d.salary) || 0;
  const fixed = fixedList(d).reduce((a, f) => a + f.amount, 0);
  const on = $('#su-budgets') ? $('#su-budgets').checked : true;
  const target = on ? $$('#su-budget-list input').reduce((a, el) => a + (parseAmount(el.value) || 0), 0) : 0;
  const save = salary - fixed - target;
  box.replaceChildren(
    salary ? bucketBar({ income: salary, fixed, target }) : null,
    bucketRow('b-fixed', '固定費', '手が出せない', formatYen(fixed), '', '', '', pctOf(fixed, salary)),
    bucketRow('b-target', '目標予算', 'おさえる', on ? formatYen(target) : '—', on ? '' : '目標予算は作りません', '', '', on ? pctOf(target, salary) : ''),
    bucketRow('b-save', '貯金', '残す', salary && on ? (save < 0 ? `−${formatYen(-save)}` : formatYen(save)) : '—',
      salary ? (save < 0 && on ? '固定費と目標予算が手取りより多くなっています' : '手取り − 固定費 − 目標予算') : '手取りの月収を入れると計算します',
      save < 0 && on ? 'neg' : '', save < 0 && on ? 'neg' : '', salary && on ? pctOf(save, salary) : ''),
  );
}

function renderSetup() {
  if (!setup.draft) return;
  const total = SETUP_LAST;
  const first = setup.step === 0;
  const last = setup.step === SETUP_LAST;
  const bar = h('span');
  bar.style.width = `${(setup.step / total) * 100}%`;
  const back = h('button', { type: 'button', class: 'btn ghost', text: '戻る', onclick: () => setupGo(-1) });
  const next = h('button', { type: 'button', id: 'setup-next', class: 'btn primary', text: first ? 'はじめる' : last ? 'この内容で始める' : '次へ', onclick: () => (last ? finishSetup() : setupGo(1)) });
  $('#setup-body').replaceChildren(
    h('div', { class: 'setup-top' },
      h('div', { class: 'setup-progress', 'aria-hidden': 'true' }, bar),
      h('span', { class: 'setup-count', text: first ? '' : `${setup.step} / ${total}` })),
    h('div', { class: 'setup-main' }, ...setupStepNodes(), h('p', { class: 'error', role: 'alert', text: setup.error })),
    h('div', { class: `setup-actions${first ? ' single' : ''}` }, first ? null : back, next),
    h('button', { type: 'button', id: 'setup-skip', class: 'link setup-skip', text: state.profile.setupDone ? 'やめる' : 'あとで設定する', onclick: () => (state.profile.setupDone ? showView('settings') : skipSetup()) }),
  );
  if (last) updateSetupBuckets();
}

async function finishSetup() {
  const err = collectStep();
  if (err) { setup.error = err; renderSetup(); return; }
  const d = setup.draft;
  const today = todayISO();
  const old = new Map(state.recurring.map((r) => [r.id, r]));
  const rules = cleanRecurring(fixedList(d).map((f) => {
    const id = f.id || newRuleId();
    const o = old.get(id);
    // 止めていた固定費をまた動かすときは、止めていた間の分はさかのぼらない
    const keep = o && o.active && d.makeRecurring;
    return {
      ...f, id, active: d.makeRecurring,
      startMonth: keep ? o.startMonth : firstMonthFor(f.day, today),
      lastMonth: keep ? o.lastMonth : null,
    };
  }));
  state.profile = cleanProfile({
    name: d.name, salary: d.salary === '' ? null : Number(d.salary), age: d.age === '' ? null : Number(d.age), setupDone: true,
    setupDate: state.profile.setupDate || today,
  });
  state.recurring = rules;
  // 固定費のカテゴリが一覧になければ足す
  for (const r of rules) if (!state.categories.expense.includes(r.category)) state.categories.expense.push(r.category);
  await db.setMeta('categories', state.categories);
  if (d.makeBudgets && d.budgets) {
    const b = cleanBudgets(d.budgets);
    for (const c of Object.keys(b)) if (!state.categories.expense.includes(c)) state.categories.expense.push(c);
    state.budgets = b;
    await db.setMeta('budgets', b);
    await db.setMeta('categories', state.categories);
  }
  await db.setMeta('profile', state.profile);
  await db.setMeta('recurring', state.recurring);
  const added = await runRecurring();
  setType(state.type);
  showView('home');
  toast(added ? `設定しました。固定費を${added}件記録しました` : '設定しました');
}

// 期日が来た固定費を記録する（アプリを開いたときと、設定のあと）
async function runRecurring() {
  if (!state.recurring.some((r) => r.active)) return 0;
  const ids = new Set(state.entries.map((e) => e.id));
  const { entries, rules } = generateRecurring(state.recurring, todayISO(), ids);
  for (const e of entries) {
    await db.putEntry(e);
    state.entries.push(e);
  }
  state.recurring = rules;
  await db.setMeta('recurring', rules);
  return entries.length;
}

function renderProfileInfo() {
  const p = state.profile;
  $('#pf-name').textContent = p.name || '—';
  $('#pf-salary').textContent = p.salary ? formatYen(p.salary) : '—';
  const n = state.recurring.length;
  const total = state.recurring.reduce((a, r) => a + r.amount, 0);
  const auto = state.recurring.some((r) => r.active);
  $('#pf-fixed').textContent = n ? `${n}件・${formatYen(total)}${auto ? '（自動で記録）' : ''}` : '—';
  $('#setup-open').textContent = p.setupDone ? '設定し直す' : 'はじめの設定をする';
}

// ---------- Googleドライブ ----------
const DRIVE_DEFAULTS = {
  connected: false, auto: true, folderId: null,
  lastBackupAt: null, lastBackupDay: null, lastTryDay: null, needsReconnect: false,
};
const drive = { settings: { ...DRIVE_DEFAULTS }, token: null, expiresAt: 0, keyInfo: null, busy: false, note: '' };
const OAUTH_KEY = 'kakeibo.oauth';
const gfetch = (...args) => fetch(...args);
const driveConfigured = () => Boolean(GOOGLE_CLIENT_ID);
const tokenValid = () => Boolean(drive.token) && Date.now() < drive.expiresAt;
const redirectUri = () => `${location.origin}${location.pathname}`;

async function saveDrive(patch) {
  Object.assign(drive.settings, patch);
  try { await db.setMeta('drive', drive.settings); } catch { /* 次に開いたときにやり直す */ }
}

async function loadDrive() {
  const s = await db.getMeta('drive');
  if (s && typeof s === 'object') drive.settings = { ...DRIVE_DEFAULTS, ...s };
  const t = await db.getMeta('driveToken');
  if (t && t.token && t.expiresAt > Date.now()) { drive.token = t.token; drive.expiresAt = t.expiresAt; }
  const k = await db.getMeta('driveKey');
  if (k && k.key && k.salt) drive.keyInfo = k;
}

async function storeToken(token, expiresAt) {
  drive.token = token;
  drive.expiresAt = expiresAt;
  try { await db.setMeta('driveToken', token ? { token, expiresAt } : null); } catch { /* メモリには残る */ }
}

// Googleのログイン画面へ移る（戻ってきたら handleAuthReturn が続きをする）
function goToGoogle(intent, { silent = false } = {}) {
  const state = newState();
  try {
    localStorage.setItem(OAUTH_KEY, JSON.stringify({ state, intent, at: Date.now() }));
  } catch {
    toast('この画面ではGoogleにつなげません');
    return;
  }
  location.assign(buildAuthUrl({
    clientId: GOOGLE_CLIENT_ID, redirectUri: redirectUri(), state, silent, chooseAccount: intent === 'connect',
  }));
}

// Googleから戻ってきたときの処理。戻りでなければ false
async function handleAuthReturn() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(OAUTH_KEY) || 'null'); } catch { saved = null; }
  const res = parseAuthResponse(location.hash, saved && saved.state);
  if (!res) return false;
  history.replaceState(null, '', location.pathname + location.search);
  try { localStorage.removeItem(OAUTH_KEY); } catch { /* 何もしない */ }
  const intent = saved ? saved.intent : null;
  if (res.error) {
    if (intent === 'auto') await saveDrive({ needsReconnect: true });
    else toast(res.error === 'access_denied' ? 'Googleへの接続をやめました' : 'Googleにつなげませんでした。もう一度ためしてください');
    render();
    return true;
  }
  await storeToken(res.token, res.expiresAt);
  await saveDrive({ connected: true, needsReconnect: false });
  if (intent === 'restore') { showView('settings'); restoreFromDrive(); } else runDriveBackup({ auto: intent === 'auto' });
  return true;
}

// その日はじめて開いたときに1回だけ（アプリの操作は止めない）
async function maybeAutoBackup() {
  const today = todayISO();
  const action = autoBackupAction({
    today,
    configured: driveConfigured(),
    connected: drive.settings.connected,
    enabled: drive.settings.auto !== false,
    hasKey: Boolean(drive.keyInfo),
    online: navigator.onLine !== false,
    tokenValid: tokenValid(),
    lastBackupDay: drive.settings.lastBackupDay,
    lastTryDay: drive.settings.lastTryDay,
  });
  if (action === 'upload') runDriveBackup({ auto: true });
  if (action === 'reauth') {
    await saveDrive({ lastTryDay: today });
    goToGoogle('auto', { silent: true });
  }
}

// 自動バックアップ用の鍵（なければパスワードを聞いて作る）
async function ensureKey() {
  if (drive.keyInfo) return true;
  const pass = await askPassphrase({
    title: '自動バックアップのパスワード',
    desc: 'Googleドライブに送るバックアップをこのパスワードで暗号化します。戻すときに必要なので、パスワード管理アプリなどに控えてください。パスワード自体は保存せず、この端末だけで使える鍵として残します。',
    confirmTwice: true,
  });
  if (!pass) return false;
  const info = await createBackupKey(pass);
  drive.keyInfo = info;
  try {
    await db.setMeta('driveKey', info);
  } catch {
    drive.note = 'この端末に鍵を保存できませんでした。アプリを開き直したら「今すぐバックアップ」でパスワードを入れ直してください。';
  }
  return true;
}

async function connectDrive() {
  if (!driveConfigured()) { toast('先に js/config.js にGoogleのクライアントIDを入れてください（READMEに手順があります）'); return; }
  if (navigator.onLine === false) { toast('インターネットにつながっていません'); return; }
  if (!(await ensureKey())) return;
  goToGoogle('connect');
}

function backupPayload() {
  return {
    app: 'kakeibo',
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    entries: state.entries,
    categories: state.categories,
    budgets: state.budgets,
    budgetMode: 'targets',
    profile: state.profile,
    recurring: state.recurring,
    quick: state.quick,
    goals: state.goals,
  };
}

async function runDriveBackup({ auto = false } = {}) {
  if (drive.busy) return;
  if (!drive.keyInfo && (auto || !(await ensureKey()))) return;
  if (!tokenValid()) {
    if (auto) { await saveDrive({ needsReconnect: true }); render(); } else goToGoogle('manual');
    return;
  }
  // 記録が1件もないときは送らない（機種変更直後などに、空のバックアップがいちばん新しくならないように）
  if (!state.entries.length) {
    if (!auto) toast('Googleドライブにつながりました。記録がまだないので、バックアップは記録してから作ります');
    render();
    return;
  }
  drive.busy = true;
  renderDrive();
  let reauth = false;
  try {
    const text = await encryptBackupWithKey(backupPayload(), drive.keyInfo);
    const folderId = await findOrCreateFolder(gfetch, drive.token, drive.settings.folderId);
    await uploadBackup(gfetch, drive.token, folderId, backupFileName(), text);
    await pruneBackups(gfetch, drive.token, folderId).catch(() => 0);
    await saveDrive({ folderId, lastBackupAt: Date.now(), lastBackupDay: todayISO(), needsReconnect: false });
    drive.note = '';
    toast(auto ? '今日のバックアップをGoogleドライブに保存しました' : 'Googleドライブに保存しました');
  } catch (e) {
    if (e instanceof DriveAuthError) {
      await storeToken(null, 0);
      if (auto) await saveDrive({ needsReconnect: true }); else reauth = true;
    } else if (!auto) {
      toast(e.message || 'Googleドライブに保存できませんでした');
    }
  } finally {
    drive.busy = false;
    render();
  }
  if (reauth) goToGoogle('manual');
}

async function restoreFromDrive() {
  if (!tokenValid()) { goToGoogle('restore'); return; }
  try {
    const folderId = await findOrCreateFolder(gfetch, drive.token, drive.settings.folderId);
    await saveDrive({ folderId });
    const files = await listBackups(gfetch, drive.token, folderId);
    if (!files.length) { toast('Googleドライブにまだバックアップがありません'); return; }
    const latest = files[0];
    const when = new Date(latest.createdTime).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });
    const text = await downloadBackup(gfetch, drive.token, latest.id);
    await importBackupText(text, `Googleドライブのいちばん新しいバックアップ（${when}）`);
  } catch (e) {
    if (e instanceof DriveAuthError) { await storeToken(null, 0); goToGoogle('restore'); return; }
    toast(e.message || 'Googleドライブから戻せませんでした');
  }
}

async function disconnectDrive() {
  const ok = await confirmDialog({
    title: 'Googleドライブとの接続を解除しますか？',
    message: '自動バックアップが止まり、この端末に残した暗号化の鍵も消します。ドライブにあるバックアップは消えません。',
    ok: '解除する',
    danger: true,
  });
  if (!ok) return;
  if (drive.token) await revokeToken(gfetch, drive.token);
  await storeToken(null, 0);
  drive.keyInfo = null;
  try { await db.setMeta('driveKey', null); } catch { /* 何もしない */ }
  await saveDrive({ ...DRIVE_DEFAULTS });
  drive.note = '';
  toast('接続を解除しました');
  render();
}

let driveNoteDefault = '';
function renderDrive() {
  const s = drive.settings;
  const configured = driveConfigured();
  const on = configured && s.connected;
  const st = $('#drive-state');
  let label = 'つないでいません';
  let cls = '';
  if (!configured) label = '準備が必要です';
  else if (on && s.needsReconnect) { label = 'つなぎ直しが必要です'; cls = 'warn'; }
  else if (on) { label = drive.busy ? '保存しています…' : 'つないでいます'; cls = 'ok'; }
  st.textContent = label;
  st.className = cls;
  for (const id of ['#drive-last-row', '#drive-auto-row', '#drive-now', '#drive-restore', '#drive-disconnect']) $(id).hidden = !on;
  const connectBtn = $('#drive-connect');
  connectBtn.hidden = on && !s.needsReconnect;
  connectBtn.textContent = on ? 'つなぎ直す' : 'Googleドライブにつなぐ';
  $('#drive-last').textContent = s.lastBackupAt
    ? new Date(s.lastBackupAt).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' })
    : 'まだありません';
  $('#drive-auto').checked = s.auto !== false;
  $('#drive-now').disabled = drive.busy;
  if (!driveNoteDefault) driveNoteDefault = $('#drive-note').textContent;
  $('#drive-note').textContent = !configured
    ? '使うには、Google CloudでクライアントIDを作って js/config.js に入れてから公開してください（READMEに手順があります）。'
    : drive.note || (on && !drive.keyInfo ? '暗号化の鍵がこの端末にありません。「今すぐバックアップ」でパスワードを入れ直してください。' : driveNoteDefault);
  $('#drive-banner').hidden = !(on && s.needsReconnect);
}

// ---------- 全体 ----------
function render() {
  renderMonthLabels();
  if (state.view === 'home') renderHome();
  if (state.view === 'history') renderHistory();
  if (state.view === 'budget') renderBudget();
  if (state.view === 'summary') renderSummary();
  if (state.view === 'settings') { renderCategories(); renderStorageStatus(); renderProfileInfo(); }
  if (state.view === 'setup') renderSetup();
  renderBackupInfo();
  renderDrive();
}

function bind() {
  for (const b of $$('.tabbar button')) b.addEventListener('click', () => showView(b.dataset.view));
  for (const b of $$('[data-go]')) b.addEventListener('click', () => showView(b.dataset.go));
  for (const b of $$('#entry-form .segmented button')) b.addEventListener('click', () => setType(b.dataset.type));
  for (const b of $$('[data-month]')) {
    b.addEventListener('click', () => { state.month = shiftMonth(state.month, Number(b.dataset.month)); render(); });
  }
  for (const b of $$('[data-cat-type]')) {
    b.addEventListener('click', () => { state.catType = b.dataset.catType; renderCategories(); });
  }
  $('#amount').addEventListener('input', sizeAmount);
  $('#entry-form').addEventListener('submit', onSubmit);
  $('#cancel-edit').addEventListener('click', () => { resetForm(); showView('history'); });
  $('#delete-entry').addEventListener('click', onDelete);
  $('#category-form').addEventListener('submit', addCategory);
  for (const b of $$('[data-budget-edit]')) b.addEventListener('click', () => editBudgets(true));
  for (const b of $$('[data-preset]')) b.addEventListener('click', applyPreset);
  $('#preset-fill').addEventListener('click', fillPresetInputs);
  $('#budget-cancel').addEventListener('click', () => editBudgets(false));
  $('#budget-form').addEventListener('submit', saveBudgets);
  $('#export-btn').addEventListener('click', exportBackup);
  $('#import-btn').addEventListener('click', () => $('#import-file').click());
  $('#csv-btn').addEventListener('click', exportCsv);
  $('#setup-open').addEventListener('click', () => openSetup(true));
  $('#update-btn').addEventListener('click', checkForUpdate);
  $('#history-search').addEventListener('input', () => renderHistory());
  $('#goal-add').addEventListener('click', () => openGoalDialog());
  $('#goal-form').addEventListener('submit', saveGoal);
  $('#gd-cancel').addEventListener('click', () => $('#goal-dialog').close());
  $('#gd-delete').addEventListener('click', deleteGoal);
  $('#goal-move-form').addEventListener('submit', (ev) => { ev.preventDefault(); moveGoal(1); });
  $('#gm-out').addEventListener('click', () => moveGoal(-1));
  $('#gm-cancel').addEventListener('click', () => $('#goal-move-dialog').close());
  // 開いている行は、ほかのところを触ったら閉じる
  document.addEventListener('pointerdown', (ev) => { if (openSwipe && !openSwipe.contains(ev.target)) closeSwipe(); }, true);
  $('#receipt-btn').addEventListener('click', () => $('#receipt-file').click());
  $('#receipt-file').addEventListener('change', onReceiptPicked);
  $('#receipt-form').addEventListener('submit', saveReceipt);
  $('#rc-cancel').addEventListener('click', () => { const d = $('#receipt-dialog'); if (d.open) d.close(); ai.items = []; });
  $('#ai-save').addEventListener('click', saveAiKey);
  $('#ai-provider').addEventListener('change', changeAiProvider);
  $('#ai-clear').addEventListener('click', clearAiKey);
  $('#fixed-add').addEventListener('click', () => openFixedDialog());
  $('#fixed-form').addEventListener('submit', saveFixed);
  $('#fd-cancel').addEventListener('click', closeFixedDialog);
  $('#fd-delete').addEventListener('click', deleteFixed);
  $('#fd-move').addEventListener('click', moveFixedToBudget);
  $('#pdf-btn').addEventListener('click', exportPdf);
  for (const b of $$('[data-drive-connect]')) b.addEventListener('click', connectDrive);
  $('#drive-now').addEventListener('click', () => runDriveBackup());
  $('#drive-restore').addEventListener('click', restoreFromDrive);
  $('#drive-disconnect').addEventListener('click', disconnectDrive);
  $('#drive-auto').addEventListener('change', async (ev) => { await saveDrive({ auto: ev.target.checked }); renderDrive(); });
  $('#import-file').addEventListener('change', async (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    await importBackup(f);
  });
}

// 新しい版を確かめて、あればすぐ切り替える（記録や設定はIndexedDBにあるので消えない）
// 公開されている app.js の版の番号（キャッシュを使わずに取りに行く）
async function latestVersion() {
  try {
    const res = await fetch(`js/app.js?v=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const m = (await res.text()).match(/APP_VERSION = '([0-9.]+)'/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// 古い版のファイルを消して、読み込み直す（記録や設定はIndexedDBにあるので消えない）
async function forceUpdate() {
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('kakeibo-')).map((k) => caches.delete(k)));
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) await reg.unregister();
  } finally {
    location.reload();
  }
}

async function checkForUpdate() {
  const btn = $('#update-btn');
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.getRegistration) {
    toast('この画面ではアップデートを確認できません');
    return;
  }
  btn.disabled = true;
  btn.textContent = '確認しています…';
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) { toast('この画面ではアップデートを確認できません'); return; }
    await reg.update();
    let worker = reg.waiting;
    if (!worker && reg.installing) {
      const w = reg.installing;
      worker = await new Promise((resolve) => {
        const done = () => resolve(w.state === 'installed' ? w : null);
        w.addEventListener('statechange', () => { if (w.state === 'installed' || w.state === 'redundant') done(); });
        setTimeout(() => resolve(reg.waiting || null), 15000);
      });
    }
    if (worker) {
      toast('新しい版に切り替えています…');
      worker.postMessage('skipWaiting');
    } else {
      // 念のため、公開されている版の番号をキャッシュを通さずに見る
      const latest = await latestVersion();
      if (latest && latest !== APP_VERSION) {
        toast(`新しい版（v${latest}）があります`, { label: '切り替える', run: forceUpdate });
      } else {
        toast(`最新の版です（v${APP_VERSION}）`);
      }
    }
  } catch {
    toast('確認できませんでした。インターネットにつながっているか確かめてください');
  } finally {
    btn.disabled = false;
    btn.textContent = 'アップデートを確認';
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  // 初回インストールでは再読み込みしない（更新のときだけ）
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      if (!w) return;
      w.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) {
          toast('新しいバージョンがあります', {
            label: '更新する',
            run: () => { w.postMessage('skipWaiting'); },
          });
        }
      });
    });
  }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded || !hadController) return;
    reloaded = true;
    location.reload();
  });
}

async function init() {
  $('#app-version').textContent = APP_VERSION;
  bind();
  try {
    const [entries, cats, budgets] = await Promise.all([db.getAllEntries(), db.getMeta('categories'), db.getMeta('budgets')]);
    state.entries = entries || [];
    state.budgets = cleanBudgets(budgets);
    if (cats && Array.isArray(cats.expense) && Array.isArray(cats.income)) state.categories = cats;
  } catch (e) {
    toast(`データを読み込めませんでした：${e.message || e}`);
  }
  try {
    const [profile, recurring] = await Promise.all([db.getMeta('profile'), db.getMeta('recurring')]);
    state.profile = cleanProfile(profile);
    state.recurring = cleanRecurring(recurring);
  } catch { /* なくても使える */ }
  try {
    state.quick = cleanQuick(await db.getMeta('quick'));
    state.goals = cleanGoals(await db.getMeta('goals'));
  } catch { /* なくても使える */ }
  // 1.7.0までの予算には固定費の分も入っていたので、目標予算だけにする（1回だけ）
  try {
    if ((await db.getMeta('budgetMode')) !== 'targets') {
      state.budgets = toTargetBudgets(state.budgets, state.recurring);
      await db.setMeta('budgets', state.budgets);
      await db.setMeta('budgetMode', 'targets');
    }
  } catch { /* 次に開いたときにやり直す */ }
  let added = 0;
  try { added = await runRecurring(); } catch { /* 固定費の記録に失敗してもアプリは使える */ }
  try { await loadDrive(); } catch { /* ドライブの設定がなくてもアプリは使える */ }
  await loadAiKey();
  resetForm();
  if (!state.profile.setupDone && !state.profile.skipped) openSetup(false);
  else showView('home');
  if (added) toast(`今月の固定費を${added}件記録しました`);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  try {
    if (!(await handleAuthReturn())) await maybeAutoBackup();
  } catch { /* バックアップの失敗でアプリを止めない */ }
  registerServiceWorker();
}

init();
