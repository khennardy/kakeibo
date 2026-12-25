import * as db from './db.js';
import { encryptBackup, decryptBackup, createBackupKey, encryptBackupWithKey } from './crypto.js';
import {
  DEFAULT_CATEGORIES, formatYen, todayISO, monthOf, shiftMonth, monthLabel, dayLabel,
  parseAmount, summarize, groupByDate, validateBackupData, newId,
  dailyExpense, monthlyTrend, recentEntries, cleanBudgets, budgetStatus, daysInMonth, applyPresetBudgets,
} from './logic.js';
import { categoryBadge, categoryStyle, iconSvg } from './categories.js';
import { PRESET_BUDGETS } from './preset.js';
import { GOOGLE_CLIENT_ID } from './config.js';
import { monthCsv, csvFileName } from './report.js';
import {
  buildAuthUrl, parseAuthResponse, newState, autoBackupAction, backupFileName,
  findOrCreateFolder, uploadBackup, listBackups, pruneBackups, downloadBackup, revokeToken, DriveAuthError,
} from './drive.js';

export const APP_VERSION = '1.5.0';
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

const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${formatYen(Math.abs(n))}`;
const amountText = (e) => `${e.type === 'income' ? '+' : '−'}${formatYen(e.amount)}`;

// ---------- 画面切り替え ----------
function showView(name) {
  if (name !== 'budget') state.budgetEditing = false;
  state.view = name;
  for (const v of $$('.view')) v.classList.toggle('active', v.id === `view-${name}`);
  const idx = VIEWS.indexOf(name);
  $('.tab-thumb').style.transform = `translateX(${idx * 100}%)`;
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
}

function startEdit(entry) {
  state.editingId = entry.id;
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
  const limit = state.budgets[entry.category];
  if (entry.type !== 'expense' || !limit) return base;
  const spent = state.entries
    .filter((e) => e.type === 'expense' && e.category === entry.category && monthOf(e.date) === monthOf(entry.date))
    .reduce((sum, e) => sum + e.amount, 0);
  const left = limit - spent;
  return left >= 0
    ? `${base}。${entry.category}の予算は残り${formatYen(left)}です`
    : `${base}。${entry.category}が予算を${formatYen(-left)}超えました`;
}

async function onDelete() {
  const entry = state.entries.find((e) => e.id === state.editingId);
  if (!entry) return;
  const ok = await confirmDialog({
    title: 'この記録を削除しますか？',
    message: `${dayLabel(entry.date)} ${entry.category} ${formatYen(entry.amount)}`,
    ok: '削除する',
    danger: true,
  });
  if (!ok) return;
  await db.deleteEntry(entry.id);
  state.entries = state.entries.filter((e) => e.id !== entry.id);
  resetForm();
  toast('削除しました');
  showView('history');
}

// ---------- 一覧の1行 ----------
function entryRow(e, { showDate = false } = {}) {
  const sub = [showDate ? dayLabel(e.date) : null, e.memo || null].filter(Boolean).join(' ・ ');
  return h('li', {},
    h('button', { type: 'button', class: 'row-btn', onclick: () => startEdit(e) },
      categoryBadge(e.category, e.type),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-title', text: e.category }),
        sub ? h('span', { class: 'row-sub', text: sub }) : null),
      h('span', { class: `row-amt ${e.type === 'income' ? 'pos' : ''}`, text: amountText(e) })));
}

// ---------- ホーム ----------
function renderHome() {
  const month = monthOf(todayISO());
  const s = summarize(state.entries, month);
  $('#hero-month').textContent = monthLabel(month).replace(/^\d+年/, '');
  setMoney($('#hero-balance'), s.balance < 0 ? `−${formatYen(-s.balance)}` : formatYen(s.balance));
  $('#hero-income').textContent = formatYen(s.income);
  $('#hero-expense').textContent = formatYen(s.expense);
  const meter = $('#hero-meter');
  const note = $('#hero-note');
  if (s.income > 0) {
    const pct = Math.round((s.expense / s.income) * 100);
    meter.style.width = `${Math.min(100, pct)}%`;
    meter.classList.toggle('over', pct > 100);
    note.textContent = pct > 100
      ? `収入より ${formatYen(s.expense - s.income)} 多く使っています`
      : `収入の ${pct}% を使いました`;
  } else {
    meter.style.width = s.expense ? '100%' : '0%';
    meter.classList.remove('over');
    note.textContent = s.count ? '今月の収入はまだ記録されていません' : '今月の記録はまだありません';
  }
  renderHomeBudget(month);
  const recent = recentEntries(state.entries, 5);
  const list = $('#recent-list');
  list.replaceChildren(...recent.map((e) => entryRow(e, { showDate: true })));
  if (!recent.length) list.replaceChildren(h('li', {}, h('p', { class: 'empty', text: '記録するとここに表示されます' })));
}

function renderHomeBudget(month) {
  const card = $('#home-budget');
  const b = budgetStatus(state.entries, month, state.budgets, todayISO());
  card.hidden = !b.totalLimit;
  if (!b.totalLimit) return;
  const lv = `lv-${b.level}`;
  const left = $('#home-budget-left');
  left.textContent = b.totalLeft >= 0 ? `残り ${formatYen(b.totalLeft)}` : `${formatYen(-b.totalLeft)} オーバー`;
  left.className = `bm-left ${b.level === 'ok' ? '' : lv}`;
  const meter = $('#home-budget-meter');
  meter.style.width = `${Math.min(100, b.ratio * 100)}%`;
  meter.className = b.level === 'ok' ? '' : lv;
  const over = b.rows.filter((r) => r.level === 'over').map((r) => r.category);
  const warn = b.rows.filter((r) => r.level === 'warn').map((r) => r.category);
  const parts = [`予算 ${formatYen(b.totalLimit)} のうち ${Math.round(b.ratio * 100)}% を使いました`];
  if (over.length) parts.push(`${over.join('・')}がオーバー`);
  else if (warn.length) parts.push(`${warn.join('・')}が残りわずか`);
  else if (b.perDay) parts.push(`1日あたり ${formatYen(b.perDay)} まで`);
  $('#home-budget-note').textContent = parts.join('。');
}

// ---------- 予算 ----------
function renderBudgetRing(b) {
  const svg = $('#budget-ring');
  const r = 50;
  const c = 2 * Math.PI * r;
  const r2 = 38;
  const c2 = 2 * Math.PI * r2;
  const used = Math.min(1, b.ratio) * c;
  const color = b.level === 'over' ? 'var(--over)' : b.level === 'warn' ? 'var(--warn)' : 'var(--pos)';
  // 内側の細い輪：今月の経過日数（ペースの目安）
  const today = todayISO();
  const elapsed = monthOf(today) === state.month
    ? Number(today.slice(8, 10)) / daysInMonth(state.month)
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
  if (editing) { renderBudgetForm(); $('#unbudgeted-wrap').hidden = true; return; }
  if (!has) { $('#unbudgeted-wrap').hidden = true; return; }

  const b = budgetStatus(state.entries, state.month, state.budgets, todayISO());
  renderBudgetRing(b);
  const pct = $('#budget-pct');
  pct.replaceChildren(String(Math.round(b.ratio * 100)), h('span', { class: 'ring-pct', text: '%' }));
  pct.className = b.level === 'ok' ? '' : `lv-${b.level}`;
  $('#budget-left').textContent = b.totalLeft >= 0 ? `残り ${formatYen(b.totalLeft)}` : `${formatYen(-b.totalLeft)} オーバー`;
  $('#budget-total').textContent = formatYen(b.totalLimit);
  $('#budget-spent').textContent = formatYen(b.totalSpent);
  const perday = $('#budget-perday');
  if (b.daysLeft && b.totalLeft > 0) {
    perday.replaceChildren('あと', h('strong', { text: `${b.daysLeft}日` }), '。1日あたり ', h('strong', { text: formatYen(b.perDay) }), ' まで使えます');
  } else if (b.totalLeft < 0) {
    perday.textContent = `予算を${formatYen(-b.totalLeft)}超えています`;
  } else {
    perday.textContent = '';
  }

  const rows = [...b.rows].sort((x, y) => y.ratio - x.ratio);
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

  $('#unbudgeted-wrap').hidden = !b.unbudgeted.length;
  $('#unbudgeted-list').replaceChildren(...b.unbudgeted.map(({ category, amount }) => h('li', {},
    h('div', { class: 'row' },
      categoryBadge(category, 'expense'),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title', text: category })),
      h('span', { class: 'row-amt', text: formatYen(amount) })))));
}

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
        h('label', { for: `budget-in-${i}`, text: c }),
        h('span', { class: 'yen-in' }, h('span', { text: '¥' }), input)));
  }));
  updateBudgetFormTotal();
}

function updateBudgetFormTotal() {
  const total = $$('#budget-inputs input').reduce((sum, el) => sum + (parseAmount(el.value) || 0), 0);
  $('#budget-form-total').textContent = formatYen(total);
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
  toast(Object.keys(clean).length ? '予算を保存しました' : '予算をすべて外しました');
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

// 印刷用の月のレポートを作って、印刷の画面を開く（PDFとして保存できる）
function exportPdf() {
  const month = state.month;
  const s = summarize(state.entries, month);
  const b = budgetStatus(state.entries, month, state.budgets);
  const list = state.entries
    .filter((e) => monthOf(e.date) === month)
    .sort((x, y) => x.date.localeCompare(y.date) || (x.createdAt || 0) - (y.createdAt || 0));
  const th = (t, n) => h('th', { class: n ? 'n' : null, text: t });
  const td = (t, cls) => h('td', { class: cls || null, text: t });
  const table = (head, rows) => h('table', {}, h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...rows));
  const limits = new Map(b.rows.map((r) => [r.category, r]));
  const catRows = s.expenseByCategory.map((r) => {
    const lim = limits.get(r.category);
    const pct = s.expense ? `${Math.round((r.amount / s.expense) * 100)}%` : '';
    return h('tr', {}, td(r.category), td(formatYen(r.amount), 'n'), td(pct, 'n'),
      td(lim ? formatYen(lim.limit) : '—', 'n'),
      td(lim ? (lim.left >= 0 ? formatYen(lim.left) : `${formatYen(-lim.left)} 超過`) : '—', `n${lim && lim.left < 0 ? ' over' : ''}`));
  });
  for (const r of b.rows) {
    if (!s.expenseByCategory.some((x) => x.category === r.category)) {
      catRows.push(h('tr', {}, td(r.category), td(formatYen(0), 'n'), td('0%', 'n'), td(formatYen(r.limit), 'n'), td(formatYen(r.left), 'n')));
    }
  }
  const totals = [['収入', formatYen(s.income)], ['支出', formatYen(s.expense)], ['収支', signed(s.balance)]];
  if (b.totalLimit) totals.push(['予算の残り', b.totalLeft >= 0 ? formatYen(b.totalLeft) : `${formatYen(-b.totalLeft)} 超過`]);
  const report = $('#print-report');
  report.replaceChildren(
    h('h1', { text: `家計簿 ${monthLabel(month)}` }),
    h('p', { class: 'pr-sub', text: `${new Date().toLocaleDateString('ja-JP')} 作成 ・ 記録 ${s.count}件` }),
    h('div', { class: 'pr-totals' }, ...totals.map(([k, v]) => h('div', {}, h('span', { text: k }), h('strong', { text: v })))),
    h('h2', { text: 'カテゴリ別の支出' }),
    catRows.length
      ? table([th('カテゴリ'), th('金額', 1), th('割合', 1), th('予算', 1), th('予算の残り', 1)], catRows)
      : h('p', { text: 'この月の支出はありません。' }),
    s.incomeByCategory.length ? h('h2', { text: '収入' }) : null,
    s.incomeByCategory.length
      ? table([th('カテゴリ'), th('金額', 1)], s.incomeByCategory.map((r) => h('tr', {}, td(r.category), td(formatYen(r.amount), 'n'))))
      : null,
    h('h2', { text: '明細' }),
    list.length
      ? table([th('日付'), th('カテゴリ'), th('種類'), th('金額', 1), th('メモ')], list.map((e) => h('tr', {},
        td(dayLabel(e.date)), td(e.category), td(e.type === 'income' ? '収入' : '支出'), td(amountText(e), 'n'), td(e.memo || ''))))
      : h('p', { text: 'この月の記録はありません。' }),
    h('p', { class: 'pr-foot', text: '家計簿アプリで作成' }),
  );
  const done = () => { report.replaceChildren(); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  try {
    window.print();
  } catch {
    toast('この画面では印刷を開けませんでした');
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
  await db.replaceAll(data.entries, data.categories, data.budgets);
  state.entries = data.entries;
  state.categories = data.categories;
  state.budgets = data.budgets;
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
  if (state.view === 'settings') { renderCategories(); renderStorageStatus(); }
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

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  // 初回インストールでは再読み込みしない（更新のときだけ）
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.register('sw.js').then((reg) => {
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
  try { await loadDrive(); } catch { /* ドライブの設定がなくてもアプリは使える */ }
  resetForm();
  showView('home');
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  try {
    if (!(await handleAuthReturn())) await maybeAutoBackup();
  } catch { /* バックアップの失敗でアプリを止めない */ }
  registerServiceWorker();
}

init();
