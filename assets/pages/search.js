// Student search with filters; results link to Student Profile.
import { db, must, h, mount, params, go, getGrades, getSubjects, getClasses, getSettings, getCurrentYear, subjectResult, letterGrade,
  pct, btn, table, pageHead, emptyState, studentName, input, select, combo, field, checkbox, downloadCSV, isoDate, tag } from '../lib.js';

const FIELDS = [['all', 'All fields'], ['name', 'Name'], ['adm', 'Admission no.'], ['apaar', 'APAAR ID'], ['pen', 'PEN']];

export async function render(ctx) {
  const [grades, subjects] = await Promise.all([getGrades(), getSubjects()]);
  const p = Object.fromEntries(params);
  const res = params.getAll('res');
  const flags = params.getAll('flag');
  const filtered = ['q', 'grade', 'subject'].some((k) => p[k]) || res.length || flags.length || p.former;
  const title = 'Students';
  const resultsPage = ctx.link('Search').split('?')[0];
  // The All Subjects layout, for teachers and admins: every current student listed,
  // narrowed by a dark search panel above the table (no side column).
  ctx.aside?.remove();
  let panel = null;
  {
    const form = h('form', { action: resultsPage, method: 'get', class: 'card card-dark', role: 'search', 'aria-label': 'Search students' });
    // Picking from a dropdown searches straight away; the text box searches on Enter or Search.
    const now = () => form.requestSubmit();
    const box = input({ name: 'q', value: p.q || '', placeholder: 'Name, admission no., APAAR ID or PEN', 'aria-label': 'Search students', type: 'search' });
    mount(form, h('div', { class: 'sh' }, 'Search'),
      h('div', { style: 'display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px 20px; align-items: end' },
        field('Student', box, { style: 'grid-column: span 2' }),
        field('Search in', combo(FIELDS, { value: p.in || 'all', name: 'in', label: 'Search in', onPick: now })),
        field('Grade', combo([['', 'All grades'], ...grades.map((g) => [g.id, g.name])], { value: p.grade || '', name: 'grade', label: 'Grade', onPick: now })),
        field('Subject', combo([['', 'All subjects'], ...subjects.map((x) => [x.id, x.name])], { value: p.subject || '', name: 'subject', label: 'Subject', onPick: now })),
        field('Residence', combo([['', 'Everyone'], ['Hostler', 'Hostlers'], ['Day scholar', 'Day scholars']], { value: res[0] || '', name: 'res', label: 'Residence', onPick: now })),
        h('div', { class: 'row', style: 'justify-content: space-between; grid-column: span 2' },
          h('div', { class: 'row', style: 'gap: 8px 18px' },
            checkbox('Pending documents only', flags.includes('docs'), { name: 'flag', value: 'docs', onchange: now }),
            ctx.isAdmin ? checkbox('Include former students', !!p.former, { name: 'former', value: '1', onchange: now }) : null),
          h('div', { class: 'row' }, btn('Clear', { href: ctx.link('SearchStart') }), btn('Search', { type: 'submit', primary: true, icon: 'search' })))));
    // Empty boxes stay out of the address.
    form.addEventListener('formdata', (e) => { for (const [k, v] of [...e.formData]) if (!v || (k === 'in' && v === 'all')) e.formData.delete(k); });
    panel = form;
  }

  const actions = ctx.isAdmin ? [btn('Export View', { icon: 'download', onclick: () => exportRows() })] : [];
  let exportRows = () => {};

  let q = db.from('students').select('id, full_name, display_name, admission_no, roll_no, apaar_id, pen, residential, status, grade_id, profile, grade:grade_levels(name)');
  if (!p.former) q = q.eq('status', 'active');
  if (p.grade) q = q.eq('grade_id', p.grade);
  if (res.length) q = q.in('residential', res);
  if (p.q) {
    const term = p.q.replace(/[%,()]/g, ' ').trim();
    const like = `%${term}%`;
    const cols = { name: ['full_name', 'display_name'], adm: ['admission_no'], apaar: ['apaar_id'], pen: ['pen'] }[p.in] || ['full_name', 'display_name', 'admission_no', 'apaar_id', 'pen'];
    q = q.or(cols.map((c) => `${c}.ilike.${like}`).join(','));
  }
  let rows = must(await q.order('full_name'));

  const ids = rows.map((r) => r.id);
  const year = await getCurrentYear();
  const [att, docs] = ids.length ? await Promise.all([
    db.from('attendance').select('student_id, status').in('student_id', ids).gte('on_date', year.starts_on).lte('on_date', year.ends_on).then(must),
    flags.includes('docs') ? db.from('student_documents').select('student_id').eq('submitted', false).in('student_id', ids).then(must) : [],
  ]) : [[], []];
  // The subject filter and each student's total percentage to date
  // (the average of their academic subjects, as on the student page).
  const total = new Map();
  if (ids.length) {
    const [classes, settings] = await Promise.all([getClasses(year.id), getSettings()]);
    const enrol = classes.length ? must(await db.from('enrollments').select('class_id, student_id').in('class_id', classes.map((c) => c.id)).in('student_id', ids)) : [];
    if (p.subject) {
      const inSubject = new Set(enrol.filter((e) => classes.find((c) => c.id === e.class_id)?.subject_id === +p.subject).map((e) => e.student_id));
      rows = rows.filter((r) => inSubject.has(r.id));
    }
    const academic = classes.filter((c) => c.subject.academic !== false);
    const evals = academic.length ? must(await db.from('evaluations').select('id, class_id, max_marks, weight').in('class_id', academic.map((c) => c.id))) : [];
    const marks = evals.length ? must(await db.from('marks').select('evaluation_id, student_id, marks, absent').in('evaluation_id', evals.map((e) => e.id)).in('student_id', ids)) : [];
    rows.forEach((r) => {
      const pcts = academic.filter((c) => enrol.some((e) => e.class_id === c.id && e.student_id === r.id))
        .map((c) => subjectResult(c, evals, marks, settings, r.id).pct).filter((x) => x !== null);
      total.set(r.id, pcts.length ? pcts.reduce((a, x) => a + x, 0) / pcts.length : null);
    });
  }
  const totalText = (r) => (total.get(r.id) === null || total.get(r.id) === undefined ? '—' : `${pct(total.get(r.id))} · ${letterGrade(total.get(r.id))}`);
  const attPct = new Map();
  ids.forEach((id) => { const a = att.filter((x) => x.student_id === id); attPct.set(id, a.length ? (a.filter((x) => x.status !== 'A').length / a.length) * 100 : null); });

  if (flags.includes('docs')) { const s = new Set(docs.map((d) => d.student_id)); rows = rows.filter((r) => s.has(r.id)); }

  // Admins see each student's attendance today, with a way to take it when it's missing.
  const today = ctx.isAdmin ? new Map(must(await db.from('attendance').select('student_id, status').eq('on_date', isoDate())).map((x) => [x.student_id, x.status])) : null;
  const TODAY = { P: ['Present', 'ok'], A: ['Absent', 'bad'], L: ['Late', 'warn'] };
  const todayCell = (r) => (today.has(r.id) ? tag(...TODAY[today.get(r.id)])
    : r.grade_id ? btn('Not marked · Take', { small: true, href: ctx.link('Attendance', { grade: r.grade_id }) }) : h('span', { class: 'muted small' }, 'Not marked'));
  const sort = p.sort || 'name';
  const gradePos = (r) => grades.find((g) => g.id === r.grade_id)?.position ?? 999;
  rows.sort((a, b) => sort === 'adm' ? String(a.admission_no).localeCompare(String(b.admission_no), undefined, { numeric: true })
    : sort === 'roll' ? gradePos(a) - gradePos(b) || (a.roll_no ?? 999) - (b.roll_no ?? 999)
    : sort === 'total' ? (total.get(b.id) ?? -1) - (total.get(a.id) ?? -1)
    : sort === 'att' ? (attPct.get(a.id) ?? 101) - (attPct.get(b.id) ?? 101) : a.full_name.localeCompare(b.full_name));
  const chips = [p.q && `“${p.q}”`, p.grade && `Grade: ${grades.find((g) => g.id === +p.grade)?.name}`,
    p.subject && `Subject: ${subjects.find((x) => x.id === +p.subject)?.name}`, ...res,
    flags.includes('docs') && 'Pending documents', p.former && 'Including former'].filter(Boolean);
  // Export the list as filtered and sorted on screen; the file name says which filters were on.
  const slug = (x) => String(x).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  exportRows = () => downloadCSV(['current-students', ...chips.map(slug)].filter(Boolean).join('_').slice(0, 120) + '.csv', [['Adm. No.', 'Student', 'Grade', 'Roll No.', 'Residential', 'Attendance', 'Total %', 'Grade (letter)', 'Status'],
    ...rows.map((r) => [r.admission_no, r.full_name, r.grade?.name, r.roll_no, r.residential, attPct.get(r.id) === null ? '' : pct(attPct.get(r.id)),
      total.get(r.id) == null ? '' : pct(total.get(r.id)), total.get(r.id) == null ? '' : letterGrade(total.get(r.id)), r.status])]);

  const sortSel = select([['name', 'Name (A–Z)'], ['adm', 'Adm. No.'], ['roll', 'Roll No.'], ['total', 'Total %, high to low'], ['att', 'Attendance']], sort, {
    style: 'width: auto; height: 32px', onchange: (e) => { const u = new URLSearchParams(location.search); u.set('sort', e.target.value); go(resultsPage + '?' + u); },
  });

  const head = [pageHead(title, `Every current student in the school (${year.name}). Search by name or ID, or narrow the list by grade, subject or residence. Click a name to open the student’s profile.`, actions), panel];
  mount(ctx.main, h('div', { class: 'stack' }, head,
    h('div', { class: 'spread', style: 'align-items: center' },
      h('div', { class: 'row' }, h('b', {}, !filtered ? `${rows.length} current student${rows.length === 1 ? '' : 's'}` : `${rows.length} result${rows.length === 1 ? '' : 's'}`), chips.map((c) => h('span', { class: 'tag' }, c)),
        chips.length ? h('a', { href: ctx.link('SearchStart'), class: 'small', 'aria-label': 'Clear search' }, 'Clear') : null),
      h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'Sort by'), sortSel)),
    table([
      { label: 'Student', th: true, render: (r) => h('a', { href: ctx.link('Student', { id: r.id }) }, r.full_name) },
      { label: 'Grade', render: (r) => r.grade?.name || '—' },
      { label: 'Roll No.', cls: 'num', render: (r) => r.roll_no ?? '—' },
      { label: 'Residential', render: (r) => r.residential || '—' },
      { label: 'Attendance', cls: 'num', render: (r) => pct(attPct.get(r.id)) },
      ...(today ? [{ label: 'Today’s Attendance', render: todayCell }] : []),
      { label: 'Total %', cls: 'num', render: totalText },
      ...(p.former ? [{ label: 'Status', render: (r) => r.status }] : []),
    ], rows, { empty: 'No students match. Try a shorter name or fewer filters.' })));
}
