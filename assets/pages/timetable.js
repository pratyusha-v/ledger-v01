// Timetable (admin): one grade's, teacher's or room's week (or the whole school's).
// "Arrange classes" mode: type a class from the checklist into a period; turn on
// Rearrange to drag placed classes around (with a holding area to park them in).
// Clashes are flagged, and publishing updates every teacher's timetable.
import { db, must, h, mount, param, go, combo, getCurrentYear, getTerms, getPeriods, getGrades, getSubjects, getStaff, getSettings, getClasses,
  fmtDMY, btn, card, tag, pageHead, emptyState, input, select, field, modal, toast, busy, confirmBox } from '../lib.js';
import { DAYS, currentTerm } from './scheduling.js';

const short = (name) => (name || '').replace(/^(Ms|Mr|Mrs|Dr)\.?\s+/i, '');
const VIEWS = [['school', 'Whole school'], ['grade', 'Grade'], ['teacher', 'Teacher'], ['room', 'Room']];
const VIEW_KEY = 'ledger-timetable-view';
const recallView = () => { try { return JSON.parse(localStorage.getItem(VIEW_KEY)) || {}; } catch { return {}; } };
const rememberView = (v) => { try { localStorage.setItem(VIEW_KEY, JSON.stringify(v)); } catch { /* storage off */ } };

export async function render(ctx) {
  const year = await getCurrentYear();
  const [terms, periods, grades, subjects, staff, settings, rooms] = await Promise.all([
    getTerms(year.id), getPeriods(), getGrades(), getSubjects(), getStaff(), getSettings(),
    db.from('rooms').select('*').order('name').then(must)]);
  if (!terms.length) { mount(ctx.main, emptyState('No terms set up', 'Add the academic year’s terms before building the timetable.', btn('Change period times', { href: 'AdminTerms.html?view=times' }), 'cal')); return; }

  const def = await currentTerm(year);
  const termId = Number(param('term')) || def.id;
  // Opens on the last view used (or Grade, first grade), not the dense whole-school grid.
  const saved = recallView();
  const views = VIEWS.map(([k]) => k);
  const by = views.includes(param('by')) ? param('by') : views.includes(saved.by) ? saved.by : 'grade';
  const teachers = staff.filter((s) => s.role === 'teacher');
  const options = by === 'grade' ? grades.map((g) => String(g.id)) : by === 'teacher' ? teachers.map((t) => t.id) : by === 'room' ? rooms.map((r) => String(r.id)) : [];
  const wanted = param('id') || (saved.by === by ? saved.id : null);
  const target = by === 'school' ? null : options.includes(wanted) ? wanted : options[0] || '';
  rememberView({ by, id: target });
  const editing = param('edit') === '1';
  const days = DAYS.slice(0, settings.week_days === 'Mon–Fri' ? 5 : 6);
  const url = (q) => 'AdminTimetable.html?' + new URLSearchParams(Object.entries({ by, id: target, term: termId, edit: editing ? '1' : '', ...q }).filter(([, v]) => v));
  const classes = await getClasses(year.id);
  const classFor = (s) => terms.some((t) => t.id === termId) && classes.find((c) => c.grade_id === s.grade_id && c.subject_id === s.subject_id);

  const [original, status] = await Promise.all([
    db.from('timetable_slots').select('*').eq('term_id', termId).then(must),
    db.from('timetable_status').select('*').eq('term_id', termId).maybeSingle().then(must)]);
  let plan = must(await db.from('timetable_plan').select('*').eq('year_id', year.id));

  // Working copy; edits stay here until Save & Publish.
  let uid = 0;
  const working = original.map((s) => ({ ...s, uid: ++uid }));
  let dirty = false;
  let rearrange = false;
  const buffer = []; // classes parked while rearranging: { bid, grade_id, subject_id, teacher_id, room_id }
  let bid = 0;
  let picked = null; // { kind: 'slot', uid } | { kind: 'plan', id } for click-to-place

  const gradeOf = (id) => grades.find((g) => g.id === id);
  const subjectOf = (id) => subjects.find((s) => s.id === id);
  const staffOf = (id) => staff.find((s) => s.id === id);
  const roomOf = (id) => rooms.find((r) => r.id === id);
  const colour = (slot) => (subjectOf(slot.subject_id)?.academic === false ? 'extra' : 'g' + (grades.findIndex((g) => g.id === slot.grade_id) % 7));
  const inView = (x) => by === 'school' || (by === 'grade' ? x.grade_id === +target : by === 'teacher' ? x.teacher_id === target : x.room_id === +target);

  // Clashes: a teacher, room or grade in two places in the same period.
  const conflicts = () => {
    const out = [], bad = new Set();
    const check = (kind, keyOf, label) => {
      const m = new Map();
      working.forEach((s) => { const k = keyOf(s); if (k) (m.get(k) || m.set(k, []).get(k)).push(s); });
      m.forEach((list) => { if (list.length > 1) { out.push({ kind, label: label(list[0]), list }); list.forEach((s) => bad.add(s.uid)); } });
    };
    check('teacher', (s) => s.teacher_id && `${s.day}:${s.period_id}:${s.teacher_id}`, (s) => `${staffOf(s.teacher_id)?.name || 'A teacher'} is double-booked`);
    check('room', (s) => s.room_id && `${s.day}:${s.period_id}:${s.room_id}`, (s) => `${roomOf(s.room_id)?.name || 'A room'} is double-booked`);
    check('grade', (s) => `${s.day}:${s.period_id}:${s.grade_id}`, (s) => `${gradeOf(s.grade_id)?.name} has two subjects at once`);
    return { out, bad };
  };
  const unplaced = () => plan.filter((p) => inView(p)).map((p) => ({ p, left: p.periods_per_week - working.filter((s) => s.grade_id === p.grade_id && s.subject_id === p.subject_id).length }))
    .filter((x) => x.left > 0).sort((a, b) => gradeOf(a.p.grade_id).position - gradeOf(b.p.grade_id).position || subjectOf(a.p.subject_id).position - subjectOf(b.p.subject_id).position);

  // Moving things around.
  const place = (what, day, periodId) => {
    if (what.kind === 'slot') {
      const s = working.find((x) => x.uid === what.uid);
      if (!s) return;
      s.day = day; s.period_id = periodId;
    } else if (what.kind === 'buffer') {
      const i = buffer.findIndex((x) => x.bid === what.bid);
      if (i < 0) return;
      const [b] = buffer.splice(i, 1);
      working.push({ uid: ++uid, term_id: termId, grade_id: b.grade_id, subject_id: b.subject_id, teacher_id: b.teacher_id, room_id: b.room_id, day, period_id: periodId });
    } else {
      const p = plan.find((x) => x.id === what.id);
      if (!p) return;
      working.push({ uid: ++uid, term_id: termId, grade_id: p.grade_id, subject_id: p.subject_id, teacher_id: p.teacher_id, room_id: p.room_id, day, period_id: periodId });
    }
    dirty = true; picked = null; draw();
  };
  const park = (slotUid) => {
    const i = working.findIndex((x) => x.uid === slotUid);
    if (i < 0) return;
    const [s] = working.splice(i, 1);
    buffer.push({ bid: ++bid, grade_id: s.grade_id, subject_id: s.subject_id, teacher_id: s.teacher_id, room_id: s.room_id });
    dirty = true; draw();
  };
  const unplace = (slotUid) => { const i = working.findIndex((x) => x.uid === slotUid); if (i >= 0) working.splice(i, 1); dirty = true; picked = null; draw(); };
  const dropTarget = (el, onDrop) => {
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('drop-on'); });
    el.addEventListener('dragleave', () => el.classList.remove('drop-on'));
    el.addEventListener('drop', (e) => {
      e.preventDefault(); el.classList.remove('drop-on');
      try { onDrop(JSON.parse(e.dataTransfer.getData('text/plain'))); } catch { /* not ours */ }
    });
  };
  const draggable = (el, what) => {
    el.draggable = true;
    el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', JSON.stringify(what)); e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); });
    el.addEventListener('dragend', () => el.classList.remove('dragging'));
  };

  // Full names, never codes; a period with no teacher says so as a warning.
  const chipText = (s) => {
    const name = subjectOf(s.subject_id)?.name || 'Subject';
    const top = by === 'grade' ? name : `${gradeOf(s.grade_id)?.name} · ${name}`;
    const teacher = staffOf(s.teacher_id);
    const bottom = by === 'teacher' ? h('small', {}, roomOf(s.room_id)?.name || 'No room')
      : teacher ? h('small', {}, short(teacher.name)) : h('small', { class: 'unassigned' }, 'Unassigned');
    return [h('b', {}, top), bottom];
  };

  const gridBox = h('div', {});
  const trayBox = h('div', {});
  const conflictBox = h('div', {});
  const changes = h('span', {});
  const statusBox = h('div', {});

  function chip(s, bad) {
    const label = `${gradeOf(s.grade_id)?.name} · ${subjectOf(s.subject_id)?.name} · ${staffOf(s.teacher_id)?.name || 'Unassigned'} · ${roomOf(s.room_id)?.name || 'No room'}${bad ? ' · Clash' : ''}`;
    const flag = bad ? h('span', { class: 'flag' }, h('span', { 'aria-hidden': 'true' }, '⚠'), ' Clash') : null;
    if (!editing) {
      // Each class opens its gradebook; the full details show on hover and keyboard focus.
      const c = classFor(s);
      const kids = [chipText(s), flag];
      const props = { class: `tchip ${colour(s)}${bad ? ' clash' : ''}`, title: label, 'data-tip': label };
      return c ? h('a', { ...props, href: `AdminMain.html?class=${c.id}`, 'aria-label': `${label}. Open class` }, kids) : h('div', { ...props, tabindex: '0', 'aria-label': label }, kids);
    }
    const el = h('div', { class: `tchip ${colour(s)}${bad ? ' clash' : ''}${picked?.kind === 'slot' && picked.uid === s.uid ? ' picked' : ''}`, title: label },
      h('div', { class: 'tchip-body' }, chipText(s)),
      h('button', { type: 'button', class: 'tchip-x', 'aria-label': `Unplace ${label}`, onclick: (e) => { e.stopPropagation(); unplace(s.uid); } }, '×'),
      flag);
    if (rearrange) draggable(el, { kind: 'slot', uid: s.uid });
    return el;
  }

  // Typing a class into a period: the choices are classes in this view still to be placed.
  const typeIn = (day, periodId) => {
    const opts = unplaced().map(({ p, left }) => [p.id, `${by === 'grade' ? '' : gradeOf(p.grade_id).name + ' · '}${subjectOf(p.subject_id).name} (${left} left)`]);
    if (!opts.length) return null;
    return combo(opts, { free: true, placeholder: 'Type a class', label: 'Add a class to this period', style: 'height: 30px; font-size: 12px',
      onPick: (v) => place({ kind: 'plan', id: +v }, day, periodId) });
  };

  function drawGrid(bad) {
    const visible = working.filter(inView);
    const table = h('table', { class: 'tg ttg' },
      h('thead', {}, h('tr', {}, h('th', {}), days.map((d) => h('th', {}, d)))),
      h('tbody', {}, periods.map((p) => (p.kind === 'break'
        ? h('tr', { class: 'lunch' }, h('th', {}, p.name), h('td', { colspan: days.length }, `${p.name} · ${String(p.starts_at).slice(0, 5)}–${String(p.ends_at || '').slice(0, 5)}`))
        : h('tr', {}, h('th', {}, p.name, h('small', {}, `${String(p.starts_at || '').slice(0, 5)}–${String(p.ends_at || '').slice(0, 5)}`)),
          days.map((_, i) => {
            const day = i + 1;
            const items = visible.filter((s) => s.day === day && s.period_id === p.id)
              .sort((a, b) => gradeOf(a.grade_id).position - gradeOf(b.grade_id).position);
            const cell = h('td', { class: (editing ? 'tcell edit' : 'tcell') + (items.length ? '' : ' free'), 'aria-label': `${DAYS[i]} ${p.name}${items.length ? '' : ', free'}` },
              h('div', { class: 'tstack' }, items.length ? items.map((s) => chip(s, bad.has(s.uid))) : !editing && by !== 'school' ? h('span', { class: 'free-label' }, 'Free') : null,
                editing && !rearrange && (by === 'school' || !items.length) ? typeIn(day, p.id) : null));
            if (editing && rearrange) dropTarget(cell, (what) => place(what, day, p.id));
            return cell;
          }))))));
    mount(gridBox, h('div', { class: 'tbx', style: 'overflow-x: auto' }, table));
  }

  // Teacher, room and periods per week for a subject already in the plan.
  function editPlan(p) {
    const t = select([['', 'No teacher'], ...teachers.map((x) => [x.id, x.name])], p.teacher_id ?? '');
    const r = select([['', 'No room'], ...rooms.map((x) => [x.id, x.name])], p.room_id ?? '');
    const n = input({ type: 'number', min: 0, max: 48, value: p.periods_per_week ?? 4 });
    modal(`${gradeOf(p.grade_id).name} · ${subjectOf(p.subject_id).name}`,
      [h('div', { class: 'grid2' }, field('Teacher', t), field('Room', r), field('Periods per week', n)),
        h('p', { class: 'muted small', style: 'margin: 0' }, 'Teacher and room apply to periods you place from now on.')], {
      onSubmit: async () => {
        const per = Number(n.value);
        if (!Number.isInteger(per) || per < 0) throw new Error('Periods per week must be a whole number.');
        const saved = must(await db.from('timetable_plan').update({ teacher_id: t.value || null, room_id: r.value ? +r.value : null, periods_per_week: per }).eq('id', p.id).select().single());
        plan = [...plan.filter((x) => x.id !== saved.id), saved];
        toast('Saved');
        draw();
      },
    });
  }

  function drawTray() {
    if (!editing) return;
    const items = plan.filter(inView).map((p) => ({ p, left: p.periods_per_week - working.filter((x) => x.grade_id === p.grade_id && x.subject_id === p.subject_id).length }))
      .sort((a, b) => gradeOf(a.p.grade_id).position - gradeOf(b.p.grade_id).position || subjectOf(a.p.subject_id).position - subjectOf(b.p.subject_id).position);
    const total = items.reduce((a, x) => a + Math.max(0, x.left), 0);
    const checklist = h('ul', { class: 'tcheck', style: 'list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 6px' },
      items.map(({ p, left }) => h('li', { class: 'row', style: 'gap: 8px' },
        h('span', { 'aria-hidden': 'true', style: `width: 18px; text-align: center; color: ${left > 0 ? '#A85400' : '#2E7D4F'}` }, left > 0 ? '○' : '✓'),
        h('span', { style: left > 0 ? '' : 'color: #8A8290; text-decoration: line-through' }, `${gradeOf(p.grade_id).name} · ${subjectOf(p.subject_id).name}`),
        h('small', { class: 'muted' }, left > 0 ? `${left} left` : 'All placed'),
        h('button', { type: 'button', class: 'btn s', 'aria-label': 'Edit teacher, room or periods', title: 'Edit teacher, room or periods', onclick: () => editPlan(p) }, '✎'))));
    const holding = h('div', { class: 'ttray', 'aria-label': 'Holding area', style: 'min-height: 56px' },
      buffer.length ? buffer.map((b) => {
        const el = h('div', { class: `tchip ${colour(b)}` }, h('div', { class: 'tchip-body' }, chipText(b)));
        draggable(el, { kind: 'buffer', bid: b.bid });
        return el;
      }) : h('span', { class: 'muted small' }, 'Drop a class here to park it while you move others around.'));
    dropTarget(holding, (what) => { if (what.kind === 'slot') park(what.uid); });
    const toggle = btn(rearrange ? 'Done rearranging' : 'Rearrange', { small: true, primary: rearrange, icon: 'edit', onclick: () => {
      if (rearrange && buffer.length) { toast(`${buffer.length} parked class${buffer.length === 1 ? '' : 'es'} went back to the checklist`); buffer.length = 0; }
      rearrange = !rearrange; draw();
    } });
    mount(trayBox, card(h('span', { class: 'row', style: 'width: 100%; justify-content: space-between' },
      h('span', {}, 'Classes to place ', h('span', { class: 'count tag' }, total)), toggle),
    h('p', { class: 'muted small', style: 'margin: 0' }, rearrange
      ? 'Drag classes between periods. Park a class in the holding area while you make room for it.'
      : 'Type a class into an empty period to place it. Turn on Rearrange to drag placed classes around.'),
    checklist, rearrange ? [h('b', { class: 'small' }, 'Holding area'), holding] : null));
  }

  function drawConflicts(list) {
    const periodName = (id) => periods.find((p) => p.id === id)?.name;
    mount(conflictBox, card(h('span', { id: 'conflicts' }, 'Conflicts ', h('span', { class: 'count tag' + (list.length ? ' bad' : '') }, list.length)),
      list.length ? list.map((c) => h('div', { class: 'item' }, h('div', { class: 'it' }, h('b', {}, c.label),
        h('span', {}, `${DAYS[c.list[0].day - 1]}, ${periodName(c.list[0].period_id)} · ${c.list.map((s) => `${gradeOf(s.grade_id)?.name} ${subjectOf(s.subject_id)?.name}`).join(' and ')}`)),
        by !== 'grade' || +target !== c.list[0].grade_id ? btn('Show', { small: true, href: url({ by: 'grade', id: c.list[0].grade_id }) }) : null))
        : h('p', { class: 'muted small', style: 'margin: 0' }, 'No clashes: no teacher, room or grade is in two places at once.')));
  }

  // Status bar under the title: what's left to place, clashes, and whether it's published.
  function drawStatus(clashes) {
    const left = unplaced().reduce((a, x) => a + x.left, 0);
    const where = by === 'school' ? ' across the school' : ' in this view';
    mount(statusBox, h('div', { class: 'tt-status', role: 'status' },
      h('div', { class: 'tt-stat' }, status?.published ? tag(`Published ${fmtDMY(status.published_at)}`, 'ok') : tag('Draft · not published', 'warn'), changes),
      h('div', { class: 'tt-stat' }, left ? [h('b', {}, `${left} period${left === 1 ? '' : 's'} still to place`), h('span', { class: 'muted small' }, where),
        editing ? h('span', { class: 'muted small' }, '· type them into periods from the list below') : btn('Place them', { small: true, href: url({ edit: '1' }) })]
        : h('span', {}, '✓ Every period is placed')),
      h('div', { class: 'tt-stat' }, clashes ? [h('b', { class: 'bad-text' }, h('span', { 'aria-hidden': 'true' }, '⚠ '), `${clashes} clash${clashes === 1 ? '' : 'es'}`),
        btn('Review clashes', { small: true, href: '#conflicts' })] : h('span', {}, '✓ No clashes'))));
  }

  function draw() {
    const { out, bad } = conflicts();
    const shown = out.filter((c) => c.list.some(inView));
    drawGrid(bad);
    drawTray();
    drawConflicts(shown);
    drawStatus(shown.length);
    mount(changes, dirty ? tag('Unsaved changes', 'warn') : null);
  }

  // Controls.
  // Filters: segmented links for view, grade and term; a picker for the long teacher and room lists.
  const segment = (label, items, current, hrefFor) => h('div', { class: 'segnav', role: 'group', 'aria-label': label },
    items.map(([k, text]) => h('a', { href: hrefFor(k), 'aria-current': String(k) === String(current) ? 'true' : null }, text)));
  const viewSeg = segment('View', VIEWS, by, (k) => url({ by: k, id: '' }));
  const targetSel = by === 'school' ? null : by === 'grade'
    ? segment('Grade', grades.map((g) => [g.id, g.name]), target, (k) => url({ id: k }))
    : select(by === 'teacher' ? teachers.map((s) => [s.id, s.name]) : rooms.map((r) => [r.id, r.name]), target,
      { style: 'width: auto; min-width: 200px', 'aria-label': by === 'teacher' ? 'Teacher' : 'Room', onchange: (e) => go(url({ id: e.target.value })) });
  const termSel = segment('Term', terms.map((t) => [t.id, t.name]), termId, (k) => url({ term: k }));

  const save = btn('Save & Publish', { primary: true, onclick: () => busy(save, async () => {
    const { out } = conflicts();
    if (out.some((c) => c.kind === 'grade')) throw new Error('A grade has two subjects in the same period. Move one before saving.');
    if (out.length && !(await confirmBox('Publish with clashes?', `${out.length} teacher or room clash${out.length === 1 ? '' : 'es'} still flagged. Publish anyway?`, 'Publish', false))) return;
    const same = (a, b) => ['grade_id', 'day', 'period_id', 'subject_id', 'teacher_id', 'room_id'].every((k) => a[k] === b[k]);
    const kept = new Map(working.filter((s) => s.id).map((s) => [s.id, s]));
    const remove = original.filter((o) => !kept.has(o.id) || !same(o, kept.get(o.id))).map((o) => o.id);
    const add = working.filter((s) => !s.id || remove.includes(s.id))
      .map(({ term_id, grade_id, day, period_id, subject_id, teacher_id, room_id }) => ({ term_id: term_id || termId, grade_id, day, period_id, subject_id, teacher_id, room_id }));
    if (remove.length) must(await db.from('timetable_slots').delete().in('id', remove));
    if (add.length) must(await db.from('timetable_slots').insert(add));
    must(await db.from('timetable_status').upsert({ term_id: termId, published: true, published_at: new Date().toISOString() }));
    dirty = false;
    toast('Timetable published');
    go(url({ edit: '' }));
  }).catch(() => {}) });
  const discard = btn('Discard Changes', { onclick: async () => {
    if (dirty && !(await confirmBox('Discard your changes?', 'Everything moved since the last publish goes back to how it was.', 'Discard'))) return;
    dirty = false; go(url({ edit: '' }));
  } });
  // Export the current view as a landscape A4 PDF that fits on one sheet.
  const exportBtn = btn('Export PDF', { icon: 'download', onclick: () => busy(exportBtn, async () => {
    const [{ jsPDF }, { applyPlugin }] = await Promise.all([
      import('https://cdn.jsdelivr.net/npm/jspdf@2.5.1/+esm'), import('https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.2/+esm')]);
    const FILL = ['#FFE7CC', '#EBE3F0', '#DCEBF5', '#E0F0E6', '#F7E1E7', '#FFF4C2', '#DDF1F0'];
    const fillOf = (sl) => (colour(sl) === 'extra' ? '#EFEDE9' : FILL[+colour(sl).slice(1)]);
    const lineFor = (sl) => {
      const subj = subjectOf(sl.subject_id);
      const teacher = short(staffOf(sl.teacher_id)?.name) || 'Unassigned';
      const room = roomOf(sl.room_id)?.name || 'No room';
      if (by === 'school') return `${gradeOf(sl.grade_id)?.name} · ${subj?.name} · ${teacher}`;
      if (by === 'grade') return `${subj?.name}\n${teacher} · ${room}`;
      if (by === 'teacher') return `${gradeOf(sl.grade_id)?.name} ${subj?.name}\n${room}`;
      return `${gradeOf(sl.grade_id)?.name} ${subj?.name}\n${teacher}`;
    };
    const visible = working.filter(inView);
    const at = (day, pid) => visible.filter((x) => x.day === day && x.period_id === pid).sort((a, b) => gradeOf(a.grade_id).position - gradeOf(b.grade_id).position);
    // Shrink the type until every line fits the sheet, then stretch rows to fill it.
    const linesIn = (p) => Math.max(2, ...days.map((_, i) => at(i + 1, p.id).reduce((m, x) => m + lineFor(x).split('\n').length, 0)));
    const classRows = periods.filter((p) => p.kind !== 'break');
    const breakH = 7;
    const usable = 210 - 24 - 8 - 8 - (periods.length - classRows.length) * breakH; // page minus title, bottom margin, header row, breaks
    const lines = classRows.reduce((n, p) => n + linesIn(p), 0);
    const fontSize = Math.max(4, Math.min(10, (usable - classRows.length * 2.2) / (lines * 0.3528 * 1.18)));
    const rowH = usable / Math.max(1, classRows.length);
    const body = periods.map((p) => {
      const time = [p.starts_at, p.ends_at].filter(Boolean).map((t) => String(t).slice(0, 5)).join('–');
      if (p.kind === 'break') {
        return [{ content: p.name, styles: { fontStyle: 'bold', textColor: '#6E5A70', minCellHeight: breakH, valign: 'middle' } },
          { content: time, colSpan: days.length, styles: { fillColor: '#F6F2EE', halign: 'center', valign: 'middle', textColor: '#6E5A70' } }];
      }
      return [{ content: `${p.name}\n${time}`, styles: { minCellHeight: rowH } },
        ...days.map((_, i) => {
          const items = at(i + 1, p.id);
          return { content: items.map(lineFor).join('\n'), styles: items.length === 1 ? { fillColor: fillOf(items[0]) } : {} };
        })];
    });

    const viewName = by === 'school' ? 'Whole school' : by === 'grade' ? gradeOf(+target)?.name : by === 'teacher' ? staffOf(target)?.name : roomOf(+target)?.name;
    const term = terms.find((t) => t.id === termId);
    applyPlugin(jsPDF);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.setTextColor('#2E2430');
    doc.text(`Timetable · ${viewName}`, 10, 14);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor('#6E5A70');
    doc.text(`${term?.name || ''} · ${year.name} · ${status?.published ? 'Published ' + fmtDMY(status.published_at) : 'Draft, not published'}${dirty ? ' · includes unsaved changes' : ''}`, 10, 20);
    doc.text(`Exported ${fmtDMY(new Date().toISOString())}`, 287, 20, { align: 'right' });
    doc.autoTable({
      startY: 24, margin: { top: 10, right: 10, bottom: 8, left: 10 }, theme: 'grid', pageBreak: 'avoid', rowPageBreak: 'avoid',
      head: [['', ...days]], body,
      styles: { font: 'helvetica', fontSize, cellPadding: 1.1, lineColor: '#D9D2CC', lineWidth: 0.2, textColor: '#2E2430', valign: 'top', overflow: 'linebreak' },
      headStyles: { fillColor: '#2E2430', textColor: '#FFFFFF', fontStyle: 'bold', halign: 'center', fontSize: Math.max(fontSize, 8) },
      columnStyles: { 0: { cellWidth: 20, fontStyle: 'bold', fillColor: '#F6F2EE' }, ...Object.fromEntries(days.map((_, i) => [i + 1, { cellWidth: (297 - 20 - 20) / days.length }])) },
    });
    const slug = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    doc.save(`timetable_${slug(viewName)}_${slug(term?.name)}.pdf`);
  }).catch(() => {}) });

  addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  // Grade colours are only a hint next to the written grade name; clashes carry an icon and the word.
  const legend = h('div', { class: 'row small muted tt-legend' }, by === 'grade' ? null : grades.map((g, i) => h('span', { class: 'row', style: 'gap: 6px' }, h('span', { class: `swatch g${i % 7}` }), g.name)),
    h('span', { class: 'row', style: 'gap: 6px' }, h('span', { class: 'swatch extra' }), 'Extra-curricular'),
    h('span', { class: 'row', style: 'gap: 6px' }, h('span', { class: 'flag', style: 'position: static' }, h('span', { 'aria-hidden': 'true' }, '⚠'), ' Clash'), 'Teacher, room or grade booked twice'),
    h('span', { class: 'row', style: 'gap: 6px' }, h('span', { class: 'unassigned' }, 'Unassigned'), 'No teacher yet'),
    editing ? null : h('span', {}, 'Click a class to open its gradebook.'));
  const describe = { school: 'Every grade’s week. Each period lists the classes on at that time.', grade: 'One grade’s week. Click a class to open its gradebook.',
    teacher: 'One teacher’s week, with the room for each class.', room: 'Everything booked in one room this week.' };

  mount(ctx.main, h('div', { class: 'stack' },
    pageHead(editing ? 'Arrange classes' : 'Timetable',
      editing ? 'Type classes into periods, or turn on Rearrange to drag them. Publishing updates every teacher’s timetable.' : describe[by],
      editing ? [discard, save] : [btn('Change period times', { icon: 'cal', href: 'AdminTerms.html?view=times' }), btn('Add Subject', { icon: 'plus', href: 'AdminTerms.html' }), btn('Arrange classes', { primary: true, icon: 'edit', href: url({ edit: '1' }) })]),
    statusBox,
    h('div', { class: 'tt-filters' },
      h('div', { class: 'tt-filter' }, h('span', { class: 'tt-flabel' }, 'View'), viewSeg),
      targetSel ? h('div', { class: 'tt-filter' }, h('span', { class: 'tt-flabel' }, by === 'grade' ? 'Grade' : by === 'teacher' ? 'Teacher' : 'Room'), targetSel) : null,
      h('div', { class: 'tt-filter' }, h('span', { class: 'tt-flabel' }, 'Term'), termSel),
      editing ? null : h('div', { class: 'tt-filter tt-export' }, exportBtn)),
    legend,
    editing ? trayBox : null,
    gridBox,
    conflictBox));
  draw();
}
