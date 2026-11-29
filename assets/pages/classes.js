// All Subjects (teachers) / All Class Records (admins): find any class this year by grade, subject and teacher.
import { db, must, h, mount, param, getCurrentYear, getClasses, getGrades, getPeriods, field, combo, similar, btn, table, pageHead, isoDate, tag } from '../lib.js';
import { SEARCH_KEY } from './common.js';
import { DAYS, currentTerm } from './scheduling.js';

// Every class this year in one list, narrowed by grade, subject and teacher as they type.
async function browse(ctx) {
  const [current, grades] = await Promise.all([getCurrentYear(), getGrades()]);
  const classes = await getClasses(current.id);
  const enrol = classes.length ? must(await db.from('enrollments').select('class_id').in('class_id', classes.map((c) => c.id))) : [];
  const count = (c) => enrol.filter((e) => e.class_id === c.id).length;

  // Room and class times from this term's timetable (teachers see it once published).
  const term = await currentTerm(current);
  const [periods, rooms, plan, published] = await Promise.all([
    getPeriods(),
    db.from('rooms').select('id, name').then(must),
    db.from('timetable_plan').select('grade_id, subject_id, room_id').eq('year_id', current.id).then(must),
    term ? db.from('timetable_status').select('published').eq('term_id', term.id).maybeSingle().then(must) : null,
  ]);
  const slots = term && (ctx.isAdmin || published?.published)
    ? must(await db.from('timetable_slots').select('grade_id, subject_id, day, period_id, room_id').eq('term_id', term.id)) : [];
  const slotsOf = (c) => slots.filter((x) => x.grade_id === c.grade_id && x.subject_id === c.subject_id);
  const roomName = (id) => rooms.find((r) => r.id === id)?.name;
  const roomOf = (c) => {
    const names = [...new Set(slotsOf(c).map((x) => roomName(x.room_id)).filter(Boolean))];
    if (!names.length) names.push(roomName(plan.find((x) => x.grade_id === c.grade_id && x.subject_id === c.subject_id)?.room_id));
    return names.filter(Boolean).join(', ') || '—';
  };
  const timeOf = (pid) => String(periods.find((x) => x.id === pid)?.starts_at || '').slice(0, 5);
  const timesOf = (c) => {
    const byDay = new Map();
    slotsOf(c).sort((a, b) => a.day - b.day || timeOf(a.period_id).localeCompare(timeOf(b.period_id)))
      .forEach((x) => (byDay.get(x.day) || byDay.set(x.day, []).get(x.day)).push(timeOf(x.period_id)));
    return byDay.size ? h('span', { class: 'small' }, [...byDay].map(([d, ts]) => `${DAYS[d - 1]} ${ts.join(', ')}`).join(' · '))
      : h('span', { class: 'muted small' }, 'Not on the timetable');
  };

  // Admins: has today's attendance been taken for each class that meets today?
  const dow = new Date().getDay();
  const marked = ctx.isAdmin ? new Set(must(await db.from('attendance').select('grade_id').eq('on_date', isoDate())).map((x) => x.grade_id)) : null;
  const todayCell = (c) => (!slotsOf(c).some((x) => x.day === dow) ? h('span', { class: 'muted small' }, 'No class today')
    : marked.has(c.grade_id) ? tag('Done', 'ok') : btn('Take Attendance', { small: true, primary: true, href: ctx.link('Attendance', { grade: c.grade_id, class: c.id }) }));

  // Ledger dropdowns: click for every option, or type for close and similar matches.
  const names = (list) => [...new Set(list)].sort((a, b) => a.localeCompare(b));
  const gradeSel = combo([['', 'All grades'], ...grades.map((g) => [g.id, g.name])], { value: param('grade') || '', label: 'Grade' });
  const subjIn = combo(names(classes.map((c) => c.subject.name)), { free: true, value: param('subject') || '', placeholder: 'Any subject', label: 'Subject' });
  const teachIn = combo(names(classes.map((c) => c.teacher?.name).filter(Boolean)), { free: true, value: param('teacher') || '', placeholder: 'Any teacher', label: 'Teacher' });

  const results = h('div', {});
  const draw = () => {
    const subj = subjIn.value;
    const teach = teachIn.value;
    // Typed text matches loosely too, so a small typo still finds the subject or teacher.
    const rows = classes.filter((c) => (!gradeSel.value || c.grade_id === +gradeSel.value)
      && (!subj || similar(subj, c.subject.name))
      && (!teach || similar(teach, c.teacher?.name || '')));
    const q = new URLSearchParams(Object.entries({ grade: gradeSel.value, subject: subj, teacher: teach }).filter(([, v]) => v));
    history.replaceState(null, '', location.pathname + (String(q) ? '?' + q : ''));
    try { sessionStorage.setItem(SEARCH_KEY, String(q) ? '?' + q : ''); } catch { /* storage off */ }
    mount(results, h('div', { class: 'stack', style: 'gap: 8px' },
      h('div', { class: 'muted small' }, ctx.isAdmin ? `${rows.length} class${rows.length === 1 ? '' : 'es'}` : `${rows.length} subject${rows.length === 1 ? '' : 's'}`),
      table([
        { label: 'Grade', th: true, render: (c) => c.grade.name },
        { label: 'Subject', render: (c) => h('a', { href: ctx.link(ctx.isAdmin || c.teacher_id === ctx.me.id ? 'Main' : 'AllClasses', { class: c.id, from: 'search' }) }, c.subject.name) },
        { label: 'Teacher', render: (c) => (c.teacher_id === ctx.me.id ? 'You' : c.teacher?.name || 'Not assigned') },
        { label: 'Room No.', render: roomOf },
        { label: 'Class Times', render: timesOf },
        { label: 'Students', cls: 'num', render: count },
        ...(marked ? [{ label: 'Attendance Taken Today?', render: todayCell }] : []),
      ], rows, { empty: ctx.isAdmin ? 'No classes match. Try another grade, subject or teacher.' : 'No subjects match. Try another grade, subject or teacher.' })));
  };
  [gradeSel, subjIn, teachIn].forEach((el) => el.addEventListener('input', draw));
  const clear = btn('Clear', { onclick: () => { gradeSel.set(''); subjIn.set(''); teachIn.set(''); draw(); } });
  // The list already updates as you type; Search applies the boxes and jumps to the results.
  const search = btn('Search', { primary: true, icon: 'search', onclick: () => { draw(); results.scrollIntoView({ behavior: 'smooth', block: 'start' }); } });

  mount(ctx.main, h('div', { class: 'stack' },
    ctx.isAdmin ? pageHead('All Class Records', `Every class in the school this year (${current.name}). Open a subject to see its gradebook, tests and marks.`)
      : pageHead('All Subjects', `Records for the current school year (${current.name}) only. You can view marks for every subject, and edit them only for subjects you teach.`),
    h('section', { class: 'card card-dark' }, h('div', { class: 'sh' }, 'Search'),
      h('div', { style: 'display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px 20px; align-items: end' },
        field('Grade', gradeSel), field('Subject', subjIn), field('Teacher', teachIn), h('div', { class: 'row' }, clear, search))),
    results));
  draw();
}

export function render(ctx) {
  return browse(ctx);
}
