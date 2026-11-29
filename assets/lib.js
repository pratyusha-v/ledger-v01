// Shared helpers for every Ledger page: Supabase client, session, lookups,
// small DOM builders and the gradebook maths.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

// Sign-in is off for now: without a session, Admin pages act as the demo admin and
// every other page as the demo teacher (the database reads this header).
export const DEMO_ROLE = /^Admin/.test(location.pathname.split('/').pop()) ? 'admin' : 'teacher';
export const db = createClient(SUPABASE_URL, SUPABASE_KEY, { global: { headers: { 'x-ledger-demo': DEMO_ROLE } } });

// ---------- Errors ----------
// Unwraps a Supabase response, throwing its error so pages can show it.
export function must({ data, error }) {
  if (error) throw new Error(error.message || String(error));
  return data;
}

// ---------- URL helpers ----------
export const params = new URLSearchParams(location.search);
export const param = (k) => params.get(k);
export const pageName = () => (location.pathname.split('/').pop() || 'index.html').replace(/\.html$/, '') || 'index';
export const go = (href) => { location.href = href; };
// Send someone on to the right page without leaving this one in the back trail.
export const redirect = (href) => {
  try { const t = JSON.parse(sessionStorage.getItem('ledger-trail')) || []; t.pop(); sessionStorage.setItem('ledger-trail', JSON.stringify(t)); } catch { /* storage off */ }
  location.replace(href);
};

// Pages that exist in a teacher and an admin version.
const SHARED = ['Dashboard', 'Main', 'TestDetail', 'Attendance', 'Marks', 'AddTest', 'AddExtraTest', 'NewTest', 'AllClassesStart',
  'AllClasses', 'AllClassesResults', 'SearchStart', 'Search', 'Student', 'MyAccount'];

export function makeLinker(isAdmin) {
  return (name, query) => {
    const base = isAdmin && SHARED.includes(name) ? 'Admin' + name : name;
    const q = query ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')) : '';
    return base + '.html' + q;
  };
}

// Where to send someone who opened the other role's version of a page.
export function counterpart(page, isAdmin) {
  if (isAdmin) {
    if (page === 'AttendanceView') return 'AdminAttendance';
    if (page === 'MySchedule') return 'AdminTimetable';
    return SHARED.includes(page) ? 'Admin' + page : null;
  }
  if (!page.startsWith('Admin')) return null;
  const base = page.slice(5);
  return SHARED.includes(base) ? base : 'Dashboard';
}

// ---------- Session ----------
let meCache;
export async function currentStaff() {
  if (meCache !== undefined) return meCache;
  const { data: { session } } = await db.auth.getSession();
  if (!session) {
    const { data } = await db.rpc('claim_staff');
    return (meCache = data?.id ? data : null);
  }
  // "Keep me signed in" unticked: the session ends with the browser tab.
  if (localStorage.getItem('ledger-keep') === '0' && !sessionStorage.getItem('ledger-live')) {
    await db.auth.signOut();
    return (meCache = null);
  }
  const { data, error } = await db.rpc('claim_staff');
  meCache = error || !data || !data.id ? { noAccess: true, email: session.user.email } : data;
  return meCache;
}

export async function signOut() {
  await db.auth.signOut();
  go('Login.html');
}

// ---------- Cached lookups ----------
const cache = {};
function once(key, fn) { return (cache[key] ||= fn()); }
// Forget cached lookups after saving changes to them, so the next read is fresh.
export const clearCache = () => Object.keys(cache).forEach((k) => delete cache[k]);

export const getSettings = () => once('settings', async () => must(await db.from('school_settings').select('*').eq('id', 1).maybeSingle()) || { pass_mark: 35, absent_counts: 'zero' });
export const getYears = () => once('years', async () => must(await db.from('academic_years').select('*').order('starts_on', { ascending: false })));
export const getCurrentYear = async () => (await getYears()).find((y) => y.is_current) || (await getYears())[0];
export const getGrades = () => once('grades', async () => must(await db.from('grade_levels').select('*, class_teacher:staff(id, name)').order('position')));
export const getSubjects = () => once('subjects', async () => must(await db.from('subjects').select('*').order('position')));
export const getStaff = () => once('staff', async () => must(await db.from('staff').select('*').order('name')));
export const getTerms = (yearId) => once('terms' + yearId, async () => must(await db.from('terms').select('*').eq('year_id', yearId).order('position')));
export const getPeriods = () => once('periods', async () => must(await db.from('periods').select('*').order('position')));

const CLASS_SELECT = 'id, year_id, grade_id, subject_id, teacher_id, mandatory, grade:grade_levels(id, name, position, class_teacher_id), subject:subjects(id, name, short_name, position, academic), teacher:staff(id, name)';
export async function getClasses(yearId) {
  return once('classes' + yearId, async () => {
    const rows = must(await db.from('classes').select(CLASS_SELECT).eq('year_id', yearId));
    return rows.sort((a, b) => a.grade.position - b.grade.position || a.subject.position - b.subject.position);
  });
}
export async function getClass(id) {
  return must(await db.from('classes').select(CLASS_SELECT + ', year:academic_years(id, name, closed, is_current)').eq('id', id).maybeSingle());
}
export const className = (c) => `${c.grade.name} – ${c.subject.name}`;

// ---------- Formatting ----------
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function parseDate(d) {
  if (!d) return null;
  if (d instanceof Date) return d;
  const [y, m, day] = String(d).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, day);
}
export function fmtDate(d) {
  const x = parseDate(d);
  return x ? `${String(x.getDate()).padStart(2, '0')} ${MONTHS[x.getMonth()]} ${x.getFullYear()}` : '—';
}
export function fmtDMY(d) {
  const x = parseDate(d);
  return x ? `${String(x.getDate()).padStart(2, '0')}/${String(x.getMonth() + 1).padStart(2, '0')}/${x.getFullYear()}` : '—';
}
export function isoDate(x = new Date()) {
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}
export function ageOn(dob, on = new Date()) {
  const b = parseDate(dob);
  if (!b) return '—';
  let a = on.getFullYear() - b.getFullYear();
  if (on.getMonth() < b.getMonth() || (on.getMonth() === b.getMonth() && on.getDate() < b.getDate())) a--;
  return a;
}
export const n1 = (x) => (x === null || x === undefined || Number.isNaN(x) ? '—' : String(Math.round(x * 10) / 10));
export const pct = (x) => (x === null || x === undefined || Number.isNaN(x) ? '—' : `${(Math.round(x * 10) / 10).toFixed(1)}%`);
export const initials = (name) => (name || '?').replace(/^(Ms|Mr|Mrs|Dr)\.?\s+/i, '').trim().charAt(0).toUpperCase();
export const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
export const studentName = (s) => s.display_name || s.full_name;

// ---------- DOM ----------
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, kids);
  return el;
}
function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
export function mount(target, ...kids) { target.replaceChildren(); append(target, kids); }

const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  back: '<path d="M15 18l-6-6 6-6"/>',
  star: '<path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6L2.5 9.4l6.6-.8z" fill="currentColor" stroke="none"/>',
  doc: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.3-5.5 6.5-5.5s5.7 1.9 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c1.9.8 3.1 2.5 3.5 5.2"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  up: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  down: '<path d="M3 7l6 6 4-4 8 8"/><path d="M15 17h6v-6"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17.5v.01"/>',
  'down-chev': '<path d="M6 9l6 6 6-6"/>',
};
export function icon(name, size = 15) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2');
  s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICONS[name] || '';
  return s;
}

// Buttons: a link when given href, otherwise a <button>.
export function btn(label, opts = {}) {
  const cls = ['btn', opts.primary && 'p', opts.small && 's', opts.danger && 'danger', opts.class].filter(Boolean).join(' ');
  const kids = [opts.icon && icon(opts.icon), label];
  if (opts.href) return h('a', { class: cls, href: opts.href }, kids);
  return h('button', { type: opts.type || 'button', class: cls, onclick: opts.onclick, disabled: opts.disabled }, kids);
}

export function pageHead(title, sub, actions = []) {
  return h('div', { class: 'spread page-head' },
    h('div', {}, h('h1', {}, title), sub && h('p', {}, sub)),
    actions.length ? h('div', { class: 'row', style: 'flex-shrink: 0' }, actions) : null);
}
// Back links return to the page the person actually came from. Every page load
// is recorded in a per-tab trail; filter or class changes on the same page
// replace its entry, and form pages are skipped so a save never leads back
// into the form. Without a trail (a fresh tab), the link's own target is used.
const TRAIL = 'ledger-trail';
const FORMS = ['AddTest', 'AddExtraTest', 'Marks', 'NewApplication', 'NewTransfer', 'Login', 'ForgotPassword'];
const isForm = (path) => FORMS.includes(path.replace(/^Admin/, '').replace(/\.html$/, ''));
const readTrail = () => { try { return JSON.parse(sessionStorage.getItem(TRAIL)) || []; } catch { return []; } };
const here = () => (location.pathname.split('/').pop() || 'index.html') + location.search;
export function recordVisit() {
  const url = here(), path = url.split('?')[0];
  const title = document.title.replace(/^Ledger( Admin)? – /, '').replace(/\s*\(.*\)$/, '');
  const trail = readTrail();
  let prev = trail.length - 2;
  while (prev >= 0 && isForm(trail[prev].url.split('?')[0])) prev--;
  if (prev >= 0 && trail[prev].url === url) trail.length = prev + 1; // went back (or saved a form and returned)
  else if (trail.at(-1)?.url.split('?')[0] === path) trail[trail.length - 1] = { url, title };
  else trail.push({ url, title });
  try { sessionStorage.setItem(TRAIL, JSON.stringify(trail.slice(-30))); } catch { /* storage off */ }
}
// "Recently opened" for the admin dashboard's Recent activity card: when an
// application, transfer or class gradebook is opened, remember when (per browser,
// in localStorage). The dashboard lists what was opened last first.
const OPENED = 'ledger-opened';
const OPENS = { AdminApplication: ['app', 'id'], AdminTransfers: ['transfer', 'id'], AdminNewTransfer: ['transfer', 'id'], AdminMain: ['class', 'class'] };
export function readOpened() { try { return JSON.parse(localStorage.getItem(OPENED)) || {}; } catch { return {}; } }
export function noteOpened() {
  const [kind, key] = OPENS[pageName()] || [];
  const id = kind && new URLSearchParams(location.search).get(key);
  if (!id) return;
  const opened = readOpened();
  opened[`${kind}:${id}`] = Date.now();
  try { localStorage.setItem(OPENED, JSON.stringify(opened)); } catch { /* storage off */ }
}
// Pages that retitle themselves once loaded keep their trail entry's title in step, so back links name them right.
export function retitleVisit(title) {
  const trail = readTrail();
  if (!trail.length || trail.at(-1).url !== here() || trail.at(-1).title === title) return;
  trail[trail.length - 1].title = title;
  try { sessionStorage.setItem(TRAIL, JSON.stringify(trail)); } catch { /* storage off */ }
}
// Pages that update their filters in place (history.replaceState) keep the trail's entry current.
const replaceState = history.replaceState.bind(history);
history.replaceState = (...args) => {
  replaceState(...args);
  const trail = readTrail();
  if (trail.length) {
    trail[trail.length - 1].url = here();
    try { sessionStorage.setItem(TRAIL, JSON.stringify(trail)); } catch { /* storage off */ }
  }
};
function previousPage() {
  const trail = readTrail();
  const path = here().split('?')[0];
  for (let i = trail.length - 2; i >= 0; i--) {
    const p = trail[i].url.split('?')[0];
    if (p !== path && !isForm(p)) return trail[i];
  }
  return null;
}
export const backLink = (label, href) => {
  const prev = previousPage();
  return h('a', { class: 'back', href: prev ? prev.url : href }, icon('back', 14), prev ? `Back to ${prev.title}` : label);
};
export const stat = (value, label) => h('div', { class: 'stat' }, h('b', {}, value), h('span', {}, label));
export const card = (title, ...body) => h('section', { class: 'card' }, title && h('div', { class: 'sh' }, title), ...body);
export function emptyState(title, text, action, iconName = 'doc') {
  return h('section', { class: 'empty', 'aria-label': 'Empty state' }, icon(iconName, 48), h('h2', {}, title), text && h('p', {}, text), action);
}
export const loading = (text = 'Loading…') => h('div', { class: 'app-loading', role: 'status' }, text);
export const errorBox = (e) => h('div', { class: 'app-error', role: 'alert' }, 'Something went wrong: ', e.message || String(e));
export function tag(text, kind) { return h('span', { class: 'tag' + (kind ? ' ' + kind : '') }, text); }

// Form controls.
export function field(label, control, opts = {}) {
  return h('label', { class: 'fl', style: opts.style }, label, control);
}
export function input(props = {}) { return h('input', { class: 'in', ...props }); }

// ---------- Type-to-find dropdowns (Ledger's own, not the browser's) ----------
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
function editDistance(a, b, cap) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > cap) return cap + 1;
    prev = cur;
  }
  return prev[b.length];
}
// How close `query` is to `text`: 0 is a start-of-name match; higher is looser; null is no match.
// Small typos count as close ("mathmatics", "teluga"); `loose` also allows letters in order ("bio sci" → "bsc").
export function similarity(query, text, { loose = true } = {}) {
  const q = fold(query), t = fold(text);
  if (!q) return 0;
  if (!t) return null;
  if (t.startsWith(q)) return 0;
  const words = t.split(' ');
  if (words.some((w) => w.startsWith(q))) return 1;
  if (t.includes(q)) return 2;
  let total = 0;
  const close = q.split(' ').every((w) => {
    const cap = w.length <= 3 ? 0 : w.length <= 6 ? 1 : 2;
    const d = Math.min(...words.map((x) => Math.min(editDistance(w, x, cap), editDistance(w, x.slice(0, w.length), cap))));
    total += d;
    return d <= cap;
  });
  if (close) return 3 + total;
  if (loose && q.length >= 3) {
    let i = 0;
    for (const ch of t.replace(/ /g, '')) if (ch === q.replace(/ /g, '')[i]) i++;
    if (i === q.replace(/ /g, '').length) return 8;
  }
  return null;
}
export const similar = (query, text) => similarity(query, text, { loose: false }) !== null;

// A text box with Ledger's dropdown. Clicking or focusing it lists every option;
// typing narrows the list to close and similar matches. options are strings or
// [value, label] pairs. With `free`, the box keeps whatever is typed (text filters);
// otherwise it holds one of the options, and `name` submits that option's value.
// The returned element has .value, .input and .set(value); it fires input/change.
let comboUid = 0;
export function combo(options, { value = '', placeholder = '', label, name, free = false, onPick, style, emptyText = 'No matches' } = {}) {
  const opts = options.map((o) => (Array.isArray(o) ? { value: String(o[0]), label: String(o[1]) } : { value: String(o), label: String(o) }));
  const id = 'combo-' + ++comboUid;
  const box = h('input', { class: 'in combo-in', type: 'text', role: 'combobox', autocomplete: 'off', spellcheck: 'false', 'aria-autocomplete': 'list',
    'aria-expanded': 'false', 'aria-controls': id, 'aria-label': label, placeholder, style });
  const list = h('div', { class: 'combo-list', role: 'listbox', id, hidden: true });
  const hidden = name ? h('input', { type: 'hidden', name }) : null;
  const caret = h('span', { class: 'combo-caret', 'aria-hidden': 'true' }, icon('down-chev', 16));
  const wrap = h('div', { class: 'combo' }, box, caret, list, hidden);
  let current = free ? null : opts.find((o) => o.value === String(value)) || null;
  let shown = [], active = -1;
  // An option whose value is '' (e.g. "All grades") shows as the placeholder.
  const show = (o) => { box.value = o && o.value !== '' ? o.label : ''; if (o && o.value === '' && !placeholder) box.placeholder = o.label; };
  if (free) box.value = value; else show(current);
  if (hidden) hidden.value = current?.value ?? '';

  const close = () => { list.hidden = true; box.setAttribute('aria-expanded', 'false'); box.removeAttribute('aria-activedescendant'); active = -1; };
  const mark = (i) => {
    active = i;
    [...list.children].forEach((el, j) => el.setAttribute('aria-selected', j === i ? 'true' : 'false'));
    const el = list.children[i];
    if (el && el.id) { box.setAttribute('aria-activedescendant', el.id); el.scrollIntoView({ block: 'nearest' }); }
  };
  const open = (all) => {
    const q = all ? '' : box.value;
    shown = q.trim() ? opts.map((o, i) => ({ o, i, s: similarity(q, o.label) })).filter((x) => x.s !== null).sort((a, b) => a.s - b.s || a.i - b.i).map((x) => x.o) : opts;
    mount(list, shown.length ? shown.map((o, i) => h('div', {
      class: 'combo-opt', role: 'option', id: `${id}-${i}`, 'aria-selected': 'false',
      onmousedown: (e) => e.preventDefault(),
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); pick(o); },
    }, o.label)) : h('div', { class: 'combo-none' }, emptyText));
    list.hidden = false;
    box.setAttribute('aria-expanded', 'true');
    const at = shown.findIndex((o) => (free ? o.label === box.value : o === current));
    mark(q.trim() ? (shown.length ? 0 : -1) : at);
  };
  const fire = () => { box.dispatchEvent(new Event('input', { bubbles: true })); box.dispatchEvent(new Event('change', { bubbles: true })); };
  function pick(o) {
    if (free) box.value = o.value === '' ? '' : o.label; else { current = o; show(o); if (hidden) hidden.value = o.value; }
    close();
    fire();
    onPick?.(o.value, o);
  }
  box.addEventListener('focus', () => open(true));
  box.addEventListener('click', () => open(true));
  box.addEventListener('input', (e) => { if (e.isTrusted) open(false); });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (list.hidden) { open(true); return; }
      if (shown.length) mark(((active < 0 ? (e.key === 'ArrowDown' ? -1 : 0) : active) + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
    } else if (e.key === 'Enter') {
      if (list.hidden) return;
      e.preventDefault();
      const o = shown[active] || (box.value.trim() ? shown[0] : null);
      if (o) pick(o); else close();
    } else if (e.key === 'Escape') {
      if (!list.hidden) { e.preventDefault(); e.stopPropagation(); close(); }
    } else if (e.key === 'Tab') close();
  });
  box.addEventListener('blur', () => {
    close();
    if (free) return;
    // A fixed-choice box goes back to its chosen option unless the text names another one exactly.
    const typed = box.value.trim().toLowerCase();
    const exact = opts.find((o) => o.label.toLowerCase() === typed);
    if (!typed) { const blank = opts.find((o) => o.value === ''); if (blank && current !== blank) pick(blank); else show(current); return; }
    if (exact && exact !== current) pick(exact); else show(current);
  });
  Object.defineProperty(wrap, 'value', { get: () => (free ? box.value.trim() : current?.value ?? '') });
  wrap.input = box;
  wrap.set = (v) => {
    if (free) box.value = v; else { current = opts.find((o) => o.value === String(v)) || null; show(current); if (hidden) hidden.value = current?.value ?? ''; }
  };
  return wrap;
}
export function textarea(props = {}) { const t = h('textarea', { class: 'ta', rows: 3, ...props }); if (props.value) t.value = props.value; return t; }
export function select(options, value, props = {}) {
  const s = h('select', { class: 'in', ...props },
    options.map((o) => {
      const [v, l] = Array.isArray(o) ? o : typeof o === 'object' ? [o.value, o.label] : [o, o];
      return h('option', { value: v ?? '' }, l);
    }));
  if (value !== undefined && value !== null) s.value = String(value);
  return s;
}
export function checkbox(label, checked, props = {}) {
  return h('label', { class: 'ck' }, h('input', { type: 'checkbox', checked: !!checked, ...props }), label);
}

// Tables: cols = [{ label, cls, th: true, render(row) }].
export function table(cols, rows, opts = {}) {
  return h('div', { class: 'tbx' },
    h('table', { class: 'tt' },
      h('thead', {}, h('tr', {}, cols.map((c) => h('th', { scope: 'col', class: c.cls }, c.label)))),
      h('tbody', {}, rows.length ? rows.map((r) => h('tr', { onclick: opts.onRow && (() => opts.onRow(r)) },
        cols.map((c) => h(c.th ? 'th' : 'td', { class: c.cls, scope: c.th ? 'row' : undefined }, c.render ? c.render(r) : r[c.key] ?? '—'))))
        : h('tr', {}, h('td', { colspan: cols.length, class: 'muted', style: 'text-align: center; height: 72px' }, opts.empty || 'Nothing here yet.')))));
}

// Tabs that switch in place (onPick handles the click) or, with hrefFor, link to another URL.
export function tabs(items, active, onPick, { hrefFor } = {}) {
  return h('div', { class: 'tabs', role: 'tablist' }, items.map((t) => {
    const [key, label, count] = Array.isArray(t) ? t : [t, t];
    const on = key === active;
    const props = { class: 'tab' + (on ? ' on' : ''), role: 'tab', 'aria-selected': on ? 'true' : 'false' };
    const kids = [label, count !== undefined && h('span', {}, count)];
    return hrefFor
      ? h('a', { ...props, href: hrefFor(key) }, kids)
      : h('button', { type: 'button', ...props, onclick: () => onPick(key) }, kids);
  }));
}

// ---------- Feedback ----------
export function toast(msg, bad = false) {
  const t = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 3200);
}

// A modal form. onSubmit(form) may return a promise; throwing keeps it open with the error shown.
export function modal(title, body, { submit = 'Save', danger = false, onSubmit } = {}) {
  const err = h('div', { class: 'app-error', hidden: true });
  const save = btn(submit, { type: 'submit', primary: !danger, danger });
  const dlg = h('dialog', { class: 'modal' },
    h('form', { method: 'dialog' }, h('h2', {}, title), body, err,
      h('div', { class: 'actions' }, btn('Cancel', { onclick: () => dlg.close() }), save)));
  dlg.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    save.disabled = true; err.hidden = true;
    try { await onSubmit?.(e.target); dlg.close(); } catch (x) { err.textContent = x.message; err.hidden = false; } finally { save.disabled = false; }
  });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
export function confirmBox(title, text, submit = 'Confirm', danger = true) {
  return new Promise((resolve) => {
    let ok = false;
    const dlg = modal(title, h('p', { style: 'margin: 0; line-height: 1.5' }, text), { submit, danger, onSubmit: () => { ok = true; } });
    dlg.addEventListener('close', () => resolve(ok));
  });
}

// A Ledger pop-up (not the browser's) with an icon, a message and one button.
// Resolves when it's closed.
export function notice(title, text, { iconName = 'check', tone = 'ok', okLabel = 'OK' } = {}) {
  return new Promise((resolve) => {
    const ok = btn(okLabel, { primary: true, onclick: () => dlg.close() });
    const dlg = h('dialog', { class: 'modal pop', 'aria-labelledby': 'pop-title' }, h('div', { class: 'pop-body' },
      h('span', { class: 'pop-icon ' + tone }, icon(iconName, 30)), h('h2', { id: 'pop-title' }, title), text ? h('p', {}, text) : null,
      h('div', { class: 'actions' }, ok)));
    dlg.addEventListener('close', () => { dlg.remove(); resolve(); });
    document.body.append(dlg);
    dlg.showModal();
    ok.focus();
  });
}

// A yes/no question where No is the highlighted, focused default. Resolves true only for Yes.
export function askNo(title, text, yesLabel = 'Yes') {
  return new Promise((resolve) => {
    let yes = false;
    const no = btn('No', { primary: true, onclick: () => dlg.close() });
    const yesBtn = btn(yesLabel, { onclick: () => { yes = true; dlg.close(); } });
    const dlg = h('dialog', { class: 'modal pop', 'aria-labelledby': 'pop-title' }, h('div', { class: 'pop-body' },
      h('span', { class: 'pop-icon warn' }, icon('alert', 30)), h('h2', { id: 'pop-title' }, title), text ? h('p', {}, text) : null,
      h('div', { class: 'actions' }, yesBtn, no)));
    dlg.addEventListener('close', () => { dlg.remove(); resolve(yes); });
    document.body.append(dlg);
    dlg.showModal();
    no.focus();
  });
}

// Warns before leaving a page with unsaved edits. Edits are any input inside
// `scope` (controls marked data-no-dirty, like sort pickers, don't count).
// In-app links get a Ledger dialog; closing or reloading the tab gets the browser's own prompt.
export function guardUnsaved(scope) {
  let dirty = false;
  const ask = () => confirmBox('Changes not saved', 'You’ve made changes that haven’t been saved. Are you sure you want to leave this page? Your changes will be lost.', 'Leave without saving');
  const mark = (e) => { if (!e.target.closest('dialog, [data-no-dirty]')) dirty = true; };
  scope.addEventListener('input', mark);
  scope.addEventListener('change', mark);
  window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('click', async (e) => {
    const a = e.target.closest?.('a[href]');
    if (!dirty || !a || a.target === '_blank' || a.getAttribute('href').startsWith('#')) return;
    e.preventDefault();
    e.stopPropagation();
    if (await ask()) { dirty = false; a.click(); }
  }, true);
  return {
    mark() { dirty = true; },
    clear() { dirty = false; },
    // For in-page navigation done in code (e.g. picking another date).
    async leave(href) { if (!dirty || (await ask())) { dirty = false; if (href) go(href); return true; } return false; },
  };
}

// Runs an async action from a button, disabling it meanwhile and reporting errors.
export async function busy(button, fn, okMsg) {
  if (button) button.disabled = true;
  try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { toast(e.message, true); throw e; } finally { if (button) button.disabled = false; }
}

// ---------- Files ----------
export function downloadCSV(filename, rows) {
  const esc = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const blob = new Blob(['﻿' + rows.map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a); a.click(); a.remove();
}
export async function uploadDocument(path, file) {
  must(await db.storage.from('documents').upload(path, file, { upsert: true }));
  return path;
}
export async function openDocument(path) {
  const { signedUrl } = must(await db.storage.from('documents').createSignedUrl(path, 60));
  window.open(signedUrl, '_blank', 'noopener');
}

// ---------- Activity ----------
export async function logActivity(me, kind, studentNameText, detail) {
  await db.from('activity_log').insert({ kind, student_name: studentNameText, detail, by_name: me.name });
}

// ---------- Gradebook maths ----------
// Weighted ("adjusted") marks: each evaluation scaled to its weight, summed.
// With absent_counts = 'excluded', an absence drops that evaluation's weight
// and the result is rescaled to the weights the student actually sat.
export function gradebook(evals, students, marks, settings) {
  const key = (e, s) => e + ':' + s;
  const m = new Map(marks.map((x) => [key(x.evaluation_id, x.student_id), x]));
  const excluded = settings?.absent_counts === 'excluded';
  const passMark = Number(settings?.pass_mark ?? 35);
  const totalMax = evals.reduce((a, e) => a + Number(e.max_marks || 0), 0);
  const totalWeight = evals.reduce((a, e) => a + Number(e.weight || 0), 0);
  const rows = students.map((s) => {
    let raw = 0, adj = 0, w = 0, entered = 0;
    const cells = evals.map((e) => {
      const r = m.get(key(e.id, s.id));
      if (!r) return { state: 'none' };
      entered++;
      if (r.absent) { if (!excluded) w += Number(e.weight || 0); return { state: 'absent' }; }
      const v = Number(r.marks);
      raw += v;
      adj += (v / Number(e.max_marks)) * Number(e.weight || 0);
      w += Number(e.weight || 0);
      return { state: 'mark', value: v };
    });
    const adjusted = entered ? (excluded && w ? (adj / w) * totalWeight : adj) : null;
    return { student: s, cells, raw: entered ? raw : null, rawPct: entered && totalMax ? (raw / totalMax) * 100 : null, adjusted };
  });
  const scored = rows.filter((r) => r.adjusted !== null);
  const avg = scored.length ? scored.reduce((a, r) => a + r.adjusted, 0) / scored.length : null;
  const hi = scored.reduce((a, r) => (!a || r.adjusted > a.adjusted ? r : a), null);
  const lo = scored.reduce((a, r) => (!a || r.adjusted < a.adjusted ? r : a), null);
  const passed = scored.filter((r) => r.adjusted >= (passMark * totalWeight) / 100).length;
  return { rows, totalMax, totalWeight, avg, hi, lo, passed, scoredCount: scored.length, passMark };
}

// One student's marks in a class, with the subject percentage to date (weighted,
// following School Settings for absences) and its letter grade.
export function subjectResult(cls, evals, marks, settings, studentId) {
  const ev = evals.filter((e) => e.class_id === cls.id);
  const mk = new Map(marks.filter((m) => !studentId || m.student_id === studentId).map((m) => [m.evaluation_id, m]));
  const excluded = settings?.absent_counts === 'excluded';
  let raw = 0, max = 0, adj = 0, w = 0, entered = 0;
  const cells = ev.map((e) => {
    const m = mk.get(e.id);
    if (!m || (!m.absent && m.marks === null)) return { e, state: 'none' };
    entered++;
    if (m.absent) { if (!excluded) { w += Number(e.weight || 0); max += Number(e.max_marks); } return { e, state: 'absent' }; }
    const v = Number(m.marks);
    raw += v; max += Number(e.max_marks);
    adj += (v / Number(e.max_marks)) * Number(e.weight || 0); w += Number(e.weight || 0);
    return { e, state: 'mark', value: v };
  });
  const p = !entered ? null : w ? (adj / w) * 100 : max ? (raw / max) * 100 : null;
  return { ev, cells, raw: entered ? raw : null, max, pct: p };
}

// Aadhaar numbers: stored as 12 digits, shown in groups of four.
export function readAadhaar(text) {
  const d = String(text || '').replace(/\D/g, '');
  if (d && d.length !== 12) throw new Error('Aadhaar number must be 12 digits.');
  return d;
}
export const fmtAadhaar = (d, masked = false) => (!d ? '' : d.length !== 12 ? d
  : masked ? `XXXX XXXX ${d.slice(8)}` : `${d.slice(0, 4)} ${d.slice(4, 8)} ${d.slice(8)}`);

// Letter grade for a percentage (CBSE-style bands).
const GRADE_BANDS = [[91, 'A1'], [81, 'A2'], [71, 'B1'], [61, 'B2'], [51, 'C1'], [41, 'C2'], [33, 'D'], [0, 'E']];
export const letterGrade = (p) => (p === null || p === undefined || Number.isNaN(p) ? '—' : GRADE_BANDS.find(([min]) => p >= min)[1]);

// Stats for one evaluation's marks.
export function testStats(evaluation, roster, marks) {
  const max = Number(evaluation.max_marks) || 0;
  const byStudent = new Map(marks.map((m) => [m.student_id, m]));
  const wrote = roster.filter((s) => { const m = byStudent.get(s.id); return m && !m.absent && m.marks !== null; });
  const absent = roster.filter((s) => byStudent.get(s.id)?.absent);
  const vals = wrote.map((s) => Number(byStudent.get(s.id).marks));
  const passMark = Math.round(max * 0.35);
  if (!vals.length) return { wrote, absent, avg: null, hi: null, lo: null, passPct: null, passMark, passed: 0 };
  const hiV = Math.max(...vals), loV = Math.min(...vals);
  const passed = vals.filter((v) => v >= passMark).length;
  return {
    wrote, absent, passMark, passed,
    avg: vals.reduce((a, b) => a + b, 0) / vals.length,
    hi: { value: hiV, student: wrote[vals.indexOf(hiV)] },
    lo: { value: loV, student: wrote[vals.indexOf(loV)] },
    passPct: (passed / roster.length) * 100,
  };
}

// Students on a class roster, in roll-number order.
export async function getRoster(classId) {
  const rows = must(await db.from('enrollments').select('student:students(*)').eq('class_id', classId));
  return rows.map((r) => r.student).filter(Boolean).sort((a, b) => (a.roll_no ?? 999) - (b.roll_no ?? 999) || a.full_name.localeCompare(b.full_name));
}
