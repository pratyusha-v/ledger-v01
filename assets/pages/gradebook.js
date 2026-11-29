// Class gradebook: students × evaluations with totals and weighted marks.
// Editable for the class's teacher and for admins; read-only for everyone else.
import {
  db, must, h, mount, param, go, redirect, getClass, getCurrentYear, getClasses, getRoster, getSettings, getGrades,
  className, gradebook, n1, pct, fmtDate, stat, btn, pageHead, emptyState, studentName, select, input, checkbox, modal, toast, initials,
} from '../lib.js';
import { classSidebar, classTabs, searchBack } from './common.js';

async function pickClassId(ctx) {
  const id = Number(param('class'));
  if (id) return id;
  const year = await getCurrentYear();
  const classes = await getClasses(year.id);
  const own = classes.find((c) => c.teacher_id === ctx.me.id);
  return (own || (ctx.isAdmin ? classes[0] : null))?.id || null;
}

// Teacher view extras: tinted initials and how the class spreads across the
// school's grading scale.
const tint = (text) => 'g' + ([...String(text)].reduce((a, c) => a + c.charCodeAt(0), 0) % 7);
export const avatar = (name) => h('span', { class: 'av ' + tint(name), 'aria-hidden': 'true' }, initials(name));

// Bands from School Settings' grading scale ("90–100%" and so on); anyone under the
// lowest band is below it. Students with no marks yet aren't counted.
function distribution(gb, scale) {
  const bands = scale.map((g) => { const m = /(\d+(?:\.\d+)?)\s*[–-]\s*(\d+(?:\.\d+)?)\s*%/.exec(g.meaning || ''); return m && { label: g.grade, min: Number(m[1]), range: `${m[1]}–${m[2]}%` }; })
    .filter(Boolean).sort((a, b) => b.min - a.min);
  const scored = gb.rows.filter((r) => r.adjusted !== null);
  if (!bands.length || !scored.length || !gb.totalWeight) return null;
  const pctOf = (r) => (r.adjusted / gb.totalWeight) * 100;
  const floor = bands.at(-1).min;
  const groups = [...bands.map((b, i) => ({ ...b, n: scored.filter((r) => pctOf(r) >= b.min && (i === 0 || pctOf(r) < bands[i - 1].min)).length })),
    { label: `Below ${bands.at(-1).label}`, range: `under ${floor}%`, n: scored.filter((r) => pctOf(r) < floor).length }];
  return h('section', { class: 'dist', 'aria-label': 'Grade distribution' },
    h('div', { class: 'dist-head' }, h('b', {}, 'Grade distribution'), h('span', {}, `Adjusted marks as a percentage, using the school’s grading scale · ${scored.length} student${scored.length === 1 ? '' : 's'} with marks`)),
    h('div', { class: 'dist-bar' }, groups.map((g, i) => h('div', {
      class: `b${i < groups.length - 1 ? Math.min(i, 3) : 4}${g.n ? '' : ' zero'}`, style: `flex: ${Math.max(g.n, 0.6)} 1 0`,
    }, h('b', {}, `${g.label} · ${g.n}`), `${g.range} · ${Math.round((g.n / scored.length) * 100)}%`))));
}

// The class stats as a condensed list, for the teacher's class column.
export async function classStatsList(cls) {
  const [roster, evals, settings] = await Promise.all([
    getRoster(cls.id), db.from('evaluations').select('*').eq('class_id', cls.id).then(must), getSettings()]);
  const marks = evals.length ? must(await db.from('marks').select('*').in('evaluation_id', evals.map((e) => e.id))) : [];
  const gb = gradebook(evals, roster, marks, settings);
  const row = (tone, label, value, note) => h('li', { class: tone }, h('span', {}, label, note ? h('small', {}, note) : null), h('b', {}, value));
  return h('section', { class: 'side-stats', 'aria-label': 'Class stats' },
    h('div', { class: 'side-h' }, 'Class stats'),
    h('ul', {},
      row('blue', 'Class average', n1(gb.avg), `adjusted, of ${n1(gb.totalWeight || 100)}`),
      row('teal', 'Highest', gb.hi ? n1(gb.hi.adjusted) : '—', gb.hi ? studentName(gb.hi.student) : null),
      row('rose', 'Lowest', gb.lo ? n1(gb.lo.adjusted) : '—', gb.lo ? studentName(gb.lo.student) : null),
      row('amber', 'Pass rate', gb.scoredCount ? pct((gb.passed / gb.scoredCount) * 100) : '—', `${gb.passed} of ${gb.scoredCount} · pass mark ${gb.passMark}`)));
}

// The gradebook table on its own, reused by the All Classes search page.
export async function gradebookSection(ctx, cls, { compact = false } = {}) {
  const teacher = !ctx.isAdmin;
  const [roster, evals, settings, scale] = await Promise.all([
    getRoster(cls.id),
    db.from('evaluations').select('*').eq('class_id', cls.id).order('held_on', { nullsFirst: false }).order('id').then(must),
    getSettings(),
    teacher ? db.from('grading_scale').select('*').order('position').then(must) : [],
  ]);
  const marks = evals.length ? must(await db.from('marks').select('*').in('evaluation_id', evals.map((e) => e.id))) : [];
  const gb = gradebook(evals, roster, marks, settings);
  const editable = (ctx.isAdmin || cls.teacher_id === ctx.me.id) && !cls.year?.closed;
  const testHref = (e) => ctx.link('TestDetail', { test: e.id });

  // Teachers see the class stats as a short list under the class column (see render);
  // admins keep the stat boxes above the table.
  const stats = teacher ? null
  : h('section', { class: 'stats', 'aria-label': 'Class stats' },
    stat(n1(gb.avg), `Class average · adjusted marks (out of ${gb.totalWeight || 100})`),
    stat(gb.hi ? n1(gb.hi.adjusted) : '—', `Highest${gb.hi ? ' · ' + studentName(gb.hi.student) : ''}`),
    stat(gb.lo ? n1(gb.lo.adjusted) : '—', `Lowest${gb.lo ? ' · ' + studentName(gb.lo.student) : ''}`),
    stat(gb.scoredCount ? pct((gb.passed / gb.scoredCount) * 100) : '—', `Pass percentage · ${gb.passed} of ${gb.scoredCount} passed (pass mark ${gb.passMark})`));

  if (!roster.length) {
    return h('div', { class: 'stack' }, emptyState('No students on this roster', editable ? 'Use Add Students to pick students for this class.' : 'The class teacher adds students to this roster.', null, 'users'));
  }

  const head = h('tr', {},
    h('th', { class: 'name', scope: 'col', style: 'text-align: left' }, teacher ? h('span', { class: 'who-cell' }, h('span', { class: 'roll' }, 'Roll'), 'Student') : 'Student'),
    evals.map((e) => h('th', { class: 'ev', scope: 'col' },
      h('div', {}, h('a', { class: 'evl', href: testHref(e) }, e.name)),
      h('div', { class: 'dt' }, fmtDate(e.held_on)),
      h('div', { class: 'sub' }, `Max ${n1(Number(e.max_marks))} · Wt. ${n1(Number(e.weight))}%`))),
    h('th', { class: 'gap', 'aria-hidden': 'true' }),
    teacher
      // Short headings for teachers; the full meaning is in each heading's tooltip.
      ? [h('th', { class: 'sum first', scope: 'col', title: `Total marks acquired, out of ${n1(gb.totalMax)}, with the raw percentage` },
        h('div', {}, 'Total'), h('div', { class: 'sub' }, `of ${n1(gb.totalMax)} · raw %`)),
      h('th', { class: 'sum adj', scope: 'col', title: `Adjusted marks: each evaluation is scaled to its weightage, (marks ÷ max marks) × weight, summed across all evaluations. Sum of weights = ${n1(gb.totalWeight)}%.` },
        h('div', {}, 'Adjusted'), h('div', { class: 'sub' }, `of ${n1(gb.totalWeight)} · weighted`))]
      : [h('th', { class: 'sum first', scope: 'col' }, h('div', {}, 'Total Marks Acquired'), h('div', { class: 'sub' }, `Out of ${n1(gb.totalMax)}`), h('div', { class: 'sub' }, 'Raw %')),
      h('th', { class: 'sum', scope: 'col', title: 'Each evaluation is scaled to its weightage: (marks ÷ max marks) × weight, summed across all evaluations.' },
        h('div', {}, 'Adjusted Marks (Weighted)'), h('div', { class: 'sub' }, `Out of ${n1(gb.totalWeight)}`), h('div', { class: 'sub' }, `Sum of weights = ${n1(gb.totalWeight)}%`))]);

  const nameLink = (s) => h('a', { class: 'nm', href: ctx.link('Student', { id: s.id }) }, studentName(s));
  const body = gb.rows.map((r) => h('tr', { 'data-name': `${studentName(r.student)} ${r.student.full_name || ''}`.toLowerCase() },
    h('th', { class: 'name', scope: 'row' }, teacher ? h('span', { class: 'who-cell' }, h('span', { class: 'roll' }, r.student.roll_no ?? '—'), avatar(studentName(r.student)), nameLink(r.student)) : nameLink(r.student)),
    r.cells.map((c) => h('td', {}, c.state === 'absent' ? h('span', { class: 'ab' }, 'Ab') : c.state === 'mark' ? n1(c.value) : h('span', { class: 'muted' }, '–'))),
    h('td', { class: 'gap' }),
    h('td', { class: 'sum first' }, h('span', { class: 'big' }, n1(r.raw)), h('span', { class: 'pct' }, pct(r.rawPct))),
    h('td', { class: teacher ? 'sum adj' : 'sum' }, h('span', { class: 'big' }, n1(r.adjusted)))));

  const legend = h('div', { class: 'row small muted' }, h('span', { class: 'ab' }, 'Ab'), ' = Absent · – = not entered', evals.length ? ' · Click a test name to see its details' + (editable ? ' and enter marks' : '') : '');
  return h('div', { class: 'stack' },
    compact ? null : stats,
    legend,
    evals.length
      ? [h('div', { style: 'overflow-x: auto' }, h('table', { class: teacher ? 'tbl frozen' : 'tbl' }, h('thead', {}, head), h('tbody', {}, body))), teacher && !compact ? distribution(gb, scale) : null]
      : emptyState('No tests yet', editable ? 'Add the first test to start the gradebook.' : 'Tests appear here once the class teacher adds them.',
        editable ? btn('Add Test', { primary: true, icon: 'plus', href: ctx.link(addTestPage(cls), { class: cls.id }) }) : null));
}

// Admins and the class's teacher tick students from the class's grade to add them to the roster in one go.
async function addStudents(ctx, cls, roster) {
  const onRoster = new Set(roster.map((s) => s.id));
  const pool = must(await db.from('students').select('id, full_name, display_name, roll_no').eq('grade_id', cls.grade_id).eq('status', 'active')
    .not('roll_no', 'is', null).order('roll_no')).filter((s) => !onRoster.has(s.id));
  if (!pool.length) { toast(`Every student in ${cls.grade.name} is already in this class`); return; }
  const picked = new Set();
  const search = input({ placeholder: 'Search by name or roll no.', 'aria-label': 'Search students' });
  const all = h('input', { type: 'checkbox', 'aria-label': 'Select all shown' });
  const count = h('span', { class: 'muted small' });
  const list = h('div', { style: 'display: flex; flex-direction: column; gap: 4px; max-height: 320px; overflow-y: auto; padding: 4px 0' });
  const shown = () => { const q = search.value.trim().toLowerCase(); return pool.filter((s) => !q || studentName(s).toLowerCase().includes(q) || s.full_name.toLowerCase().includes(q) || String(s.roll_no) === q); };
  const draw = () => {
    const rows = shown();
    mount(list, rows.length ? rows.map((s) => checkbox(`${s.roll_no} · ${studentName(s)}`, picked.has(s.id), {
      onchange: (e) => { e.target.checked ? picked.add(s.id) : picked.delete(s.id); sync(); },
    })) : h('p', { class: 'muted small', style: 'margin: 0' }, 'No students match.'));
    sync();
  };
  const sync = () => {
    const rows = shown();
    all.checked = rows.length > 0 && rows.every((s) => picked.has(s.id));
    count.textContent = `${picked.size} selected`;
  };
  search.addEventListener('input', draw);
  all.addEventListener('change', () => { shown().forEach((s) => (all.checked ? picked.add(s.id) : picked.delete(s.id))); draw(); });
  draw();
  modal(`Add students to ${className(cls)}`, [
    h('p', { class: 'muted small', style: 'margin: 0' }, `Students in ${cls.grade.name} who aren’t in this class yet. Their profiles update automatically.`),
    search,
    h('div', { class: 'spread' }, h('label', { class: 'ck' }, all, 'Select all'), count),
    list,
  ], {
    submit: 'Add Students',
    onSubmit: async () => {
      if (!picked.size) throw new Error('Tick at least one student.');
      must(await db.from('enrollments').insert([...picked].map((sid) => ({ class_id: cls.id, student_id: sid }))));
      toast(`${picked.size} student${picked.size > 1 ? 's' : ''} added to ${className(cls)}`);
      render(ctx);
    },
  });
}

// Extracurricular classes grade differently, so Add Test opens their own template.
const addTestPage = (cls) => (cls.subject?.academic === false ? 'AddExtraTest' : 'AddTest');

export async function render(ctx) {
  const id = await pickClassId(ctx);
  if (!id) {
    await classSidebar(ctx, {});
    mount(ctx.main, emptyState('No classes yet', 'You don’t teach any classes this year. Browse all classes to view others.', btn('Browse All Classes', { href: ctx.link('AllClassesStart') }), 'users'));
    return;
  }
  const cls = await getClass(id);
  if (!cls) { mount(ctx.main, emptyState('Class not found', 'It may have been removed.', btn(ctx.isAdmin ? 'Classes & Grades' : 'All Classes', { href: ctx.link('AllClassesStart') }))); return; }

  const own = cls.teacher_id === ctx.me.id;
  if (!ctx.isAdmin) {
    if (ctx.page === 'Main' && !own) return redirect(`AllClasses.html?class=${id}`);
    if (ctx.page === 'AllClasses' && own) return redirect(`Main.html?class=${id}`);
  }
  const editable = (ctx.isAdmin || own) && !cls.year?.closed;
  const browse = !ctx.isAdmin && !own;
  await classSidebar(ctx, { classId: id, browse });
  if (!ctx.isAdmin && ctx.aside?.isConnected) ctx.aside.append(h('div', { class: 'side-sep' }), await classStatsList(cls));

  const [roster, evalCount] = await Promise.all([getRoster(id), db.from('evaluations').select('id', { count: 'exact', head: true }).eq('class_id', id)]);
  const actions = [];
  if (editable) actions.push(btn('Add Students', { icon: 'plus', onclick: () => addStudents(ctx, cls, roster) }));
  if (editable) actions.push(btn('Add Test', { primary: true, icon: 'plus', href: ctx.link(addTestPage(cls), { class: id }) }));

  const notice = cls.year?.closed
    ? h('div', { class: 'note' }, `Archive · ${cls.year.name} is closed, so this class is read-only.`)
    : !editable ? h('div', { class: 'note' }, 'View only. You can see this class’s marks but can’t edit them.') : null;

  mount(ctx.main, h('div', { class: 'stack' },
    searchBack(ctx),
    notice,
    pageHead(className(cls), `${!ctx.isAdmin && own ? '' : `Teacher: ${cls.teacher?.name || 'Not assigned'} · `}${roster.length} students · ${evalCount.count ?? 0} evaluations${cls.year && !cls.year.is_current ? ' · ' + cls.year.name : ''}`, actions),
    classTabs(ctx, cls, 'gradebook'),
    await gradebookSection(ctx, cls)));
}
