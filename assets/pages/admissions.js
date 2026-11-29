// Admissions (admin): applications list, application detail with enrolment, new application.
import { db, must, h, mount, param, go, getGrades, getCurrentYear, getClasses, className, fmtDMY, isoDate, btn, card, table, tabs, tag,
  pageHead, backLink, emptyState, input, select, field, textarea, checkbox, modal, toast, busy, confirmBox, downloadCSV,
  uploadDocument, openDocument, logActivity, readAadhaar, icon } from '../lib.js';
import { APP_STATUS, appTag, KIND } from './enrollment.js';
import { siblingPicker } from './assign.js';

const DOCS = [['birth', 'Birth certificate'], ['tc', 'Transfer certificate (TC)'], ['aadhaar', 'Aadhaar (masked)'], ['report', 'Previous report card']];
const docState = (v) => (!v || v === 'missing' ? 'missing' : 'uploaded');

async function nextAppNo() {
  const last = must(await db.from('applications').select('app_no').order('id', { ascending: false }).limit(1));
  const n = last[0] ? Number(String(last[0].app_no).replace(/\D/g, '')) + 1 : 1;
  return 'APP-' + String(n).padStart(4, '0');
}

// Admissions landing: three big starts, a dated log of everything done, and a side
// column listing admissions, transfers and withdrawals by stage.
const TR_STATUS = { draft: ['Draft', ''], pending: ['Pending', 'warn'], completed: ['Completed', 'ok'], cancelled: ['Cancelled', 'bad'] };
const PER_PAGE = 20;
const appPct = (a) => {
  if (a.status === 'enrolled') return 100;
  const docs = DOCS.filter(([k]) => docState(a.documents?.[k]) === 'uploaded').length;
  const details = [a.full_name, a.dob, a.grade_id, a.guardians?.length].filter(Boolean).length;
  const stage = { draft: 0, new: 1, in_review: 2, accepted: 3 }[a.status] || 0;
  return Math.round(((details + docs + stage) / 12) * 100);
};
const trPct = (t) => (t.status === 'completed' ? 100 : t.status === 'pending' ? 80 : Math.max(0, (t.step - 1) * 20));
const wdPct = (w) => (w.status === 'completed' ? 100 : 75);
// A small ring showing how much of an application is done.
export function ring(pct) {
  const r = 9, c = 2 * Math.PI * r;
  const svg = `<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="${r}" fill="none" stroke="#E6E2DE" stroke-width="3"/>`
    + `<circle cx="12" cy="12" r="${r}" fill="none" stroke="${pct >= 100 ? '#2E7D4F' : '#FF911E'}" stroke-width="3" stroke-linecap="round" stroke-dasharray="${(c * pct) / 100} ${c}" transform="rotate(-90 12 12)"/></svg>`;
  const s = h('span', { class: 'row', style: 'gap: 6px', title: `${pct}% complete` });
  s.innerHTML = svg;
  s.append(h('span', { class: 'small' }, `${pct}%`));
  return s;
}
const GROUPS = [
  ['Admissions', [['adm-all', 'All'], ['adm-progress', 'In progress'], ['adm-enrolled', 'Enrolled']]],
  ['Transfers', [['tr-all', 'All'], ['tr-progress', 'In progress'], ['tr-done', 'Transfer Complete']]],
  ['Withdrawals', [['wd-all', 'All'], ['wd-progress', 'In progress'], ['wd-done', 'Withdrawal Complete']]],
];

function sideColumn(ctx, view, counts) {
  let aside = ctx.aside;
  if (!aside) {
    // Side column and page content sit in one row, as on the class pages.
    aside = h('aside', { 'aria-label': 'Applications', class: 'side-narrow' });
    const row = h('div', { class: 'side-row-wrap' });
    ctx.main.before(row);
    row.append(aside, ctx.main);
    ctx.aside = aside;
  }
  mount(aside, h('div', { class: 'side-card side-dark' },
    h('a', { class: 'side-link side-row', href: 'AdminAdmissions.html', 'aria-current': view ? undefined : 'true' }, h('span', {}, 'Overview')),
    GROUPS.map(([label, items]) => [h('div', { class: 'side-sep' }), h('div', { class: 'side-h' }, label),
      items.map(([k, l]) => h('a', { class: 'side-link side-row', href: `AdminAdmissions.html?view=${k}`, 'aria-current': view === k ? 'true' : undefined },
        h('span', {}, l), h('small', {}, String(counts[k]))))])));
}

async function list(ctx) {
  const view = param('view') || '';
  const [apps, trs, wds, log] = await Promise.all([
    db.from('applications').select('*, grade:grade_levels(name)').order('applied_on', { ascending: false }).then(must),
    db.from('transfers').select('*').neq('status', 'cancelled').order('created_at', { ascending: false }).then(must),
    db.from('withdrawals').select('*').order('created_at', { ascending: false }).then(must),
    db.from('activity_log').select('*').order('at', { ascending: false }).order('created_at', { ascending: false }).then(must),
  ]);
  const sets = {
    'adm-all': apps, 'adm-progress': apps.filter((a) => ['draft', 'new', 'in_review', 'accepted'].includes(a.status)), 'adm-enrolled': apps.filter((a) => a.status === 'enrolled'),
    'tr-all': trs, 'tr-progress': trs.filter((t) => ['draft', 'pending'].includes(t.status)), 'tr-done': trs.filter((t) => t.status === 'completed'),
    'wd-all': wds, 'wd-progress': wds.filter((w) => w.status === 'awaiting_tc'), 'wd-done': wds.filter((w) => w.status === 'completed'),
  };
  sideColumn(ctx, view, Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, v.length])));

  if (!view) {
    const page = Math.max(1, Number(param('p')) || 1);
    const pages = Math.max(1, Math.ceil(log.length / PER_PAGE));
    const rows = log.slice((page - 1) * PER_PAGE, page * PER_PAGE);
    const big = (label, href) => h('a', { class: 'btn p', href, style: 'flex: 1; justify-content: center; padding: 22px 16px; font-size: 16px' }, icon('plus'), label);
    mount(ctx.main, h('div', { class: 'stack' },
      pageHead('Admissions', 'Start an admission, transfer or withdrawal, and see everything done so far.'),
      h('div', { class: 'row', style: 'gap: 12px; align-items: stretch' },
        big('Start New Admission', 'AdminNewApplication.html'), big('Start New Transfer', 'AdminNewTransfer.html'), big('Start New Withdrawal', 'AdminWithdrawals.html?new=1')),
      h('h2', { style: 'margin: 8px 0 0; font-size: 18px' }, 'All actions'),
      log.length ? table([
        { label: 'Date', render: (r) => fmtDMY(r.at) }, { label: 'Type', key: 'kind' }, { label: 'Student', th: true, render: (r) => r.student_name || '—' },
        { label: 'What happened', render: (r) => r.detail || '—' }, { label: 'By', render: (r) => r.by_name || '—' },
      ], rows) : emptyState('Nothing yet', 'Admissions, transfers and withdrawals will be listed here as they happen.'),
      pages > 1 ? h('div', { class: 'row', style: 'justify-content: space-between' },
        h('span', { class: 'muted small' }, `Page ${page} of ${pages} · ${log.length} actions`),
        h('div', { class: 'row' }, page > 1 ? btn('Previous', { small: true, href: `AdminAdmissions.html?p=${page - 1}` }) : null,
          page < pages ? btn('Next', { small: true, href: `AdminAdmissions.html?p=${page + 1}` }) : null)) : null));
    return;
  }

  const rows = sets[view] || [];
  const [groupLabel, items] = GROUPS.find(([, xs]) => xs.some(([k]) => k === view)) || GROUPS[0];
  const title = `${groupLabel} · ${items.find(([k]) => k === view)[1]}`;
  const progress = view.endsWith('progress');
  let cols, startBtn;
  if (view.startsWith('adm')) {
    startBtn = btn('Start New Admission', { primary: true, icon: 'plus', href: 'AdminNewApplication.html' });
    const href = (a) => (a.status === 'enrolled' && a.student_id ? `AdminStudent.html?id=${a.student_id}` : a.status === 'draft' ? `AdminNewApplication.html?id=${a.id}` : `AdminApplication.html?id=${a.id}`);
    cols = [{ label: 'Applicant', th: true, render: (a) => h('a', { href: href(a) }, a.full_name) },
      { label: 'Grade applied', render: (a) => a.grade?.name || '—' }, { label: 'Applied on', render: (a) => fmtDMY(a.applied_on) },
      progress ? { label: 'Progress', render: (a) => ring(appPct(a)) } : { label: 'Status', render: (a) => appTag(a.status) },
      { label: '', render: (a) => btn(a.status === 'enrolled' ? 'Profile' : a.status === 'draft' ? 'Continue' : 'Open', { small: true, href: href(a) }) }];
  } else if (view.startsWith('tr')) {
    startBtn = btn('Start New Transfer', { primary: true, icon: 'plus', href: 'AdminNewTransfer.html' });
    const href = (t) => (t.status === 'draft' ? `AdminNewTransfer.html?id=${t.id}` : `AdminTransfers.html?kind=${t.kind}`);
    cols = [{ label: 'Student', th: true, render: (t) => h('a', { href: href(t) }, t.student_name) }, { label: 'Type', render: (t) => KIND[t.kind] },
      { label: 'From → To', render: (t) => `${t.from_place || '—'} → ${t.to_place || '—'}` }, { label: 'Effective date', render: (t) => fmtDMY(t.effective_on) },
      progress ? { label: 'Progress', render: (t) => ring(trPct(t)) } : { label: 'Status', render: (t) => tag(...TR_STATUS[t.status]) },
      { label: '', render: (t) => btn(t.status === 'draft' ? 'Continue' : 'Open', { small: true, href: href(t) }) }];
  } else {
    startBtn = btn('Start New Withdrawal', { primary: true, icon: 'plus', href: 'AdminWithdrawals.html?new=1' });
    cols = [{ label: 'Student', th: true, render: (w) => (w.student_id ? h('a', { href: `AdminStudent.html?id=${w.student_id}` }, w.student_name) : w.student_name) },
      { label: 'Grade', render: (w) => w.grade_name || '—' }, { label: 'Last day', render: (w) => fmtDMY(w.last_day) }, { label: 'Reason', key: 'reason' },
      progress ? { label: 'Progress', render: (w) => ring(wdPct(w)) } : { label: 'Status', render: (w) => (w.status === 'awaiting_tc' ? tag('Awaiting TC', 'warn') : tag('Withdrawal complete', 'ok')) },
      { label: '', render: (w) => (w.status === 'awaiting_tc' ? btn('TC issued', { small: true, primary: true, onclick: async () => {
        must(await db.from('withdrawals').update({ status: 'completed' }).eq('id', w.id));
        await logActivity(ctx.me, 'Withdrawal', w.student_name, 'Transfer certificate issued');
        toast('Marked as issued'); list(ctx);
      } }) : null) }];
  }
  mount(ctx.main, h('div', { class: 'stack' },
    pageHead(title, `${rows.length} ${rows.length === 1 ? 'record' : 'records'}`, [startBtn]),
    rows.length ? table(cols, rows) : emptyState('Nothing here', 'Records at this stage will be listed here.')));
}

// The applicant's details, laid out like the student profile's Personal &
// Identity, Family & Contact and Health sections so enrolling carries them over.
const RELATIONS = ['Father', 'Mother', 'Guardian', 'Grandparent', 'Sibling', 'Other'];
function applicantForm(a, grades, students) {
  const v = (x) => ({ value: x || '' });
  const f = {
    full_name: input(v(a.full_name)), display_name: input({ ...v(a.display_name), placeholder: 'Name used in class lists' }),
    dob: input({ type: 'date', ...v(a.dob) }), gender: select([['', 'Select'], 'Female', 'Male', 'Other'], a.gender || ''),
    grade_id: select([['', 'Select grade'], ...grades.map((g) => [g.id, g.name])], a.grade_id || ''),
    residential: select(['Day scholar', 'Hostler'], a.residential || 'Day scholar'),
    aadhaar_no: input({ ...v(a.aadhaar_no), maxlength: 14, inputmode: 'numeric', placeholder: '12-digit number' }),
    apaar_id: input(v(a.apaar_id)), pen: input(v(a.pen)), location: input(v(a.location)), state: input(v(a.state)),
    previous_school: input(v(a.previous_school)),
  };
  const fam = a.family || {};
  const family = { parents_health: input(v(fam.parents_health)), siblings: input({ ...v(fam.siblings), placeholder: 'e.g. 1 younger sister' }),
    guardian_behaviour: textarea({ rows: 2, value: fam.guardian_behaviour || '' }) };
  const siblings = siblingPicker(students, fam.sibling_ids || []);
  const health = textarea({ rows: 5, value: a.health_issues || '', placeholder: 'One per line, e.g.\nAsthma — carries an inhaler\nAllergic to peanuts' });

  // Guardians: as many as needed. The primary phone and primary email can be different people's.
  const tag2 = Math.random().toString(36).slice(2);
  const gRow = (g = {}) => ({ relation: select(RELATIONS, g.relation || 'Father'), name: input(v(g.name)), occupation: input(v(g.occupation)),
    phone: input({ type: 'tel', ...v(g.phone) }), email: input({ type: 'email', ...v(g.email) }),
    primaryPhone: h('input', { type: 'radio', name: 'pphone-' + tag2, checked: !!(g.primary_phone ?? g.primary) }),
    primaryEmail: h('input', { type: 'radio', name: 'pemail-' + tag2, checked: !!(g.primary_email ?? g.primary) }) });
  const gs = (a.guardians?.length ? a.guardians : [{}]).map(gRow);
  if (!gs.some((g) => g.primaryPhone.checked)) gs[0].primaryPhone.checked = true;
  if (!gs.some((g) => g.primaryEmail.checked)) gs[0].primaryEmail.checked = true;
  const gBox = h('div', { class: 'stack' });
  const drawGuardians = () => mount(gBox, gs.map((g, i) => h('div', { class: 'stack', style: 'gap: 10px; padding-bottom: 12px; border-bottom: 1px solid var(--hairline)' },
    h('div', { class: 'spread', style: 'align-items: center' }, h('b', {}, `Parent / guardian ${i + 1}`),
      h('span', { class: 'row' }, h('label', { class: 'ck' }, g.primaryPhone, 'Primary phone'), h('label', { class: 'ck' }, g.primaryEmail, 'Primary email'),
        i ? btn('Remove', { small: true, danger: true, onclick: () => {
          gs.splice(i, 1);
          if (!gs.some((x) => x.primaryPhone.checked)) gs[0].primaryPhone.checked = true;
          if (!gs.some((x) => x.primaryEmail.checked)) gs[0].primaryEmail.checked = true;
          drawGuardians();
        } }) : null)),
    h('div', { class: 'grid2' }, field('Relation', g.relation), field(`Name${i ? '' : ' *'}`, g.name), field('Occupation', g.occupation),
      field(`Phone${i ? '' : ' *'}`, g.phone), field('Email', g.email)))),
  h('div', {}, btn('Add parent / guardian', { small: true, icon: 'plus', onclick: () => { gs.push(gRow({ relation: 'Mother' })); drawGuardians(); } })));
  drawGuardians();

  const cards = [
    card('Personal & Identity', h('div', { class: 'grid2' }, field('Full name *', f.full_name), field('Short name', f.display_name), field('Date of birth *', f.dob),
      field('Gender', f.gender), field('Grade applying for *', f.grade_id), field('Residential status', f.residential), field('Aadhaar no.', f.aadhaar_no),
      field('APAAR ID', f.apaar_id), field('PEN no.', f.pen), field('Location', f.location), field('State', f.state), field('Previous school', f.previous_school))),
    card('Family & Contact', gBox, h('div', { class: 'grid2' }, field('Parents’ health status', family.parents_health), field('Siblings', family.siblings),
      field('Sibling at school', siblings, { style: 'grid-column: span 2' }), field('Parent / guardian notes', family.guardian_behaviour, { style: 'grid-column: span 2' }))),
    card('Health', field('Other health issues', health), h('p', { class: 'muted small', style: 'margin: 0' }, 'Shown under Health › Other health issues on the student’s profile once enrolled.')),
  ];

  // The application row; strict checks the fields needed to submit or enrol.
  const read = (strict) => {
    if (!f.full_name.value.trim()) throw new Error('Full name is required.');
    const guardians = gs.map((g) => ({ relation: g.relation.value, name: g.name.value.trim(), occupation: g.occupation.value.trim(), phone: g.phone.value.trim(),
      email: g.email.value.trim(), primary_phone: g.primaryPhone.checked, primary_email: g.primaryEmail.checked })).filter((g) => g.name || g.phone || g.email);
    if (strict) {
      if (!f.dob.value) throw new Error('Date of birth is required.');
      if (!f.grade_id.value) throw new Error('Choose the grade applying for.');
      if (!guardians[0]?.name || !guardians[0]?.phone) throw new Error('The first parent / guardian needs a name and phone.');
      if (!guardians.find((g) => g.primary_phone)?.phone) throw new Error('The guardian marked Primary phone needs a phone number.');
      if (guardians.some((g) => g.email) && !guardians.find((g) => g.primary_email)?.email) throw new Error('The guardian marked Primary email needs an email address.');
    }
    return {
      full_name: f.full_name.value.trim(), display_name: f.display_name.value.trim(), dob: f.dob.value || null, gender: f.gender.value || null,
      grade_id: f.grade_id.value ? +f.grade_id.value : null, residential: f.residential.value, aadhaar_no: readAadhaar(f.aadhaar_no.value),
      apaar_id: f.apaar_id.value.trim(), pen: f.pen.value.trim(), location: f.location.value.trim(), state: f.state.value.trim(),
      previous_school: f.previous_school.value.trim(), health_issues: health.value.trim(), guardians,
      family: { parents_health: family.parents_health.value.trim(), siblings: family.siblings.value.trim(), guardian_behaviour: family.guardian_behaviour.value.trim(), sibling_ids: siblings.picked },
    };
  };
  return { cards, read };
}
const activeStudents = () => db.from('students').select('id, full_name, admission_no, grade:grade_levels(name)').eq('status', 'active').order('full_name').then(must);

async function detail(ctx) {
  const id = Number(param('id'));
  const a = id ? must(await db.from('applications').select('*, grade:grade_levels(id, name)').eq('id', id).maybeSingle()) : null;
  if (!a) { mount(ctx.main, emptyState('Application not found', null, btn('Admissions', { href: 'AdminAdmissions.html' }))); return; }
  const [notes, grades, year, students] = await Promise.all([
    db.from('application_notes').select('*').eq('application_id', id).order('created_at').then(must), getGrades(), getCurrentYear(), activeStudents()]);
  const form = applicantForm(a, grades, students);
  const editable = !['enrolled', 'rejected'].includes(a.status);
  if (!editable) form.cards.forEach((c) => c.querySelectorAll('input, select, textarea, button').forEach((el) => { el.disabled = true; }));
  // Save Application keeps the edits; a new application moves to accepted.
  const saveApp = async () => {
    const row = form.read(true);
    const status = ['new', 'in_review'].includes(a.status) ? 'accepted' : a.status;
    must(await db.from('applications').update({ ...row, status }).eq('id', id));
    return row;
  };
  const reload = () => detail(ctx);
  const setStatus = async (status, note, extra = {}) => {
    must(await db.from('applications').update({ status, ...extra }).eq('id', id));
    if (note) must(await db.from('application_notes').insert({ application_id: id, author_name: ctx.me.name, body: note }));
    await logActivity(ctx.me, 'Admission', a.full_name, note || `Marked ${APP_STATUS[status][0].toLowerCase()}`);
    toast(`Application ${APP_STATUS[status][0].toLowerCase()}`); reload();
  };
  // Rejecting keeps the application on record with the reason.
  const reject = () => {
    const why = textarea({ rows: 3, placeholder: 'e.g. No seats left in Grade 7 this year' });
    modal(`Reject ${a.full_name}?`, [h('p', { class: 'muted small', style: 'margin: 0' }, 'The application stays on record as rejected, with this reason.'), field('Reason', why)], {
      submit: 'Reject', danger: true,
      onSubmit: async () => {
        if (!why.value.trim()) throw new Error('Give the reason for rejecting.');
        await setStatus('rejected', `Rejected: ${why.value.trim()}`, { reject_reason: why.value.trim() });
      },
    });
  };
  const open = ['new', 'in_review', 'accepted'].includes(a.status);
  const actions = [
    open ? btn('Reject', { danger: true, onclick: reject }) : null,
    editable ? (() => { const b = btn('Save Application', { primary: true, onclick: () => busy(b, async () => { await saveApp(); toast('Application saved'); reload(); }).catch(() => {}) }); return b; })() : null,
    a.status === 'rejected' ? btn('Reopen', { onclick: () => setStatus('in_review', null, { reject_reason: '' }) }) : null,
    a.status === 'enrolled' && a.student_id ? btn('Open Profile', { primary: true, href: `AdminStudent.html?id=${a.student_id}` }) : null,
  ];

  const docRows = DOCS.map(([key, label]) => {
    const v = a.documents?.[key];
    const has = docState(v) === 'uploaded';
    return h('div', { class: 'item' }, h('div', { class: 'it' }, h('b', {}, label)),
      h('span', { class: 'row' }, has ? tag('Uploaded', 'ok') : tag('Missing', 'bad'),
        v && v !== 'uploaded' && v !== 'missing' ? btn('View', { small: true, onclick: () => openDocument(v).catch((e) => toast(e.message, true)) }) : null,
        h('label', { class: 'btn s', style: 'cursor: pointer' }, has ? 'Replace' : 'Upload', h('input', { type: 'file', hidden: true, onchange: async (e) => {
          const f = e.target.files[0]; if (!f) return;
          try {
            const path = await uploadDocument(`applications/${id}/${key}-${f.name}`, f);
            must(await db.from('applications').update({ documents: { ...a.documents, [key]: path } }).eq('id', id));
            toast('Uploaded'); reload();
          } catch (x) { toast(x.message, true); }
        } }))));
  });

  const noteIn = textarea({ rows: 2, placeholder: 'Add a note' });
  const addNote = btn('Add Note', { small: true, onclick: () => busy(addNote, async () => {
    if (!noteIn.value.trim()) throw new Error('Write a note first.');
    must(await db.from('application_notes').insert({ application_id: id, author_name: ctx.me.name, body: noteIn.value.trim() }));
    reload();
  }).catch(() => {}) });

  // Enrol: pick grade and classes, create the student profile.
  const gradeSel = select(grades.map((g) => [g.id, g.name]), a.grade_id);
  const classBox = h('div', { class: 'stack', style: 'gap: 8px' });
  const classes = await getClasses(year.id);
  // Mandatory classes are enrolled automatically (migration 009), so they stay ticked.
  const drawClasses = () => mount(classBox, classes.filter((c) => c.grade_id === +gradeSel.value).map((c) => checkbox(className(c) + (c.mandatory ? ' · mandatory' : ''), true, { value: c.id, disabled: c.mandatory }))
    .concat(classes.some((c) => c.grade_id === +gradeSel.value) ? [] : [h('p', { class: 'muted small', style: 'margin: 0' }, 'No classes set up for this grade this year.')]));
  gradeSel.addEventListener('change', drawClasses);
  drawClasses();
  const canEnroll = !['enrolled', 'rejected'].includes(a.status);
  const enroll = btn('Enroll & Create Profile', { primary: true, disabled: !canEnroll, onclick: () => busy(enroll, async () => {
    const gradeId = +gradeSel.value;
    const app = await saveApp();
    const latest = must(await db.from('students').select('admission_no, roll_no, grade_id'));
    const nextAdm = Math.max(0, ...latest.map((s) => Number(s.admission_no) || 0)) + 1;
    const nextRoll = Math.max(0, ...latest.filter((s) => s.grade_id === gradeId).map((s) => s.roll_no || 0)) + 1;
    const student = must(await db.from('students').insert({
      admission_no: String(nextAdm), full_name: app.full_name, display_name: app.display_name || app.full_name, grade_id: gradeId, roll_no: nextRoll,
      residential: app.residential === 'Hostler' ? 'Hostler' : 'Day scholar', dob: app.dob, gender: app.gender, aadhaar_no: app.aadhaar_no || null,
      apaar_id: app.apaar_id || null, pen: app.pen || null, location: app.location || null, state: app.state || null, status: 'active',
      profile: { parents_health: app.family.parents_health, siblings: app.family.siblings, sibling_ids: app.family.sibling_ids, guardian_behaviour: app.family.guardian_behaviour },
    }).select().single());
    const gs = app.guardians.filter((g) => g.name);
    if (gs.length) must(await db.from('guardians').insert(gs.map((g, i) => ({ student_id: student.id, relation: g.relation || 'Guardian', name: g.name, occupation: g.occupation || '', phone: g.phone || '', email: g.email || '', position: i + 1, primary_phone: !!g.primary_phone, primary_email: !!g.primary_email && !!g.email }))));
    if (app.health_issues) must(await db.from('health_years').upsert({ student_id: student.id, year_id: year.id, health_issues: app.health_issues }, { onConflict: 'student_id,year_id' }));
    const picked = [...classBox.querySelectorAll('input:checked')].map((x) => ({ class_id: +x.value, student_id: student.id }));
    if (picked.length) must(await db.from('enrollments').upsert(picked, { onConflict: 'class_id,student_id', ignoreDuplicates: true }));
    // The new student already has the required documents (migration 013); mark what the application brought.
    const docRows = DOCS.map(([key, label], i) => ({ student_id: student.id, name: label, submitted: docState(a.documents?.[key]) === 'uploaded',
      handled_by: ctx.me.name, file_path: a.documents?.[key] && !['uploaded', 'missing'].includes(a.documents[key]) ? a.documents[key] : null, position: i + 1 }));
    must(await db.from('student_documents').upsert(docRows, { onConflict: 'student_id,name' }));
    must(await db.from('applications').update({ status: 'enrolled', student_id: student.id, grade_id: gradeId }).eq('id', id));
    await logActivity(ctx.me, 'Admission', app.full_name, `Enrolled in ${grades.find((g) => g.id === gradeId).name}`);
    go(`AdminStudent.html?id=${student.id}`);
  }).catch(() => {}) });

  mount(ctx.main, h('div', { class: 'stack' },
    backLink('Back to admissions', 'AdminAdmissions.html'),
    pageHead(h('span', { class: 'row' }, a.full_name, appTag(a.status)), `Application no. ${a.app_no || '—'} · Applied ${fmtDMY(a.applied_on)} for ${a.grade?.name || '—'}`, actions),
    a.status === 'rejected' ? h('div', { class: 'note' }, h('b', {}, 'Rejected. '), a.reject_reason || 'No reason recorded.') : null,
    h('div', { class: 'cols' },
      h('div', { class: 'stack' },
        ...form.cards,
        card('Documents', docRows)),
      h('div', { class: 'stack' },
        card('Notes', notes.length ? notes.map((n) => h('div', { class: 'item' }, h('div', { class: 'it' }, h('span', {}, `${n.author_name} · ${fmtDMY(n.created_at)}`), h('b', { style: 'font-weight: 400' }, n.body))))
          : h('p', { class: 'muted small', style: 'margin: 0' }, 'No notes yet.'), noteIn, h('div', {}, addNote)),
        card(h('span', {}, 'Enroll ', a.status === 'enrolled' ? h('small', {}, 'Done') : a.status === 'rejected' ? h('small', {}, 'Reopen the application to enroll') : null),
          field('Assign grade', gradeSel),
          h('div', { class: 'fl' }, 'Classes', classBox), h('div', {}, enroll),
          h('p', { class: 'muted small', style: 'margin: 0' }, 'Saves the application, creates the Student Profile with the next roll number in the grade, and adds the student to each ticked class.'))))));
}

async function newApplication(ctx) {
  const [grades, students] = await Promise.all([getGrades(), activeStudents()]);
  const id = Number(param('id'));
  const a = id ? must(await db.from('applications').select('*').eq('id', id).maybeSingle()) : {};
  const form = applicantForm(a, grades, students);
  const files = Object.fromEntries(DOCS.map(([k]) => [k, h('input', { type: 'file' })]));

  const save = (status) => async () => {
    const row = { ...form.read(status === 'new'), status };
    const year = await getCurrentYear();
    const saved = id
      ? must(await db.from('applications').update(row).eq('id', id).select().single())
      : must(await db.from('applications').insert({ ...row, app_no: await nextAppNo(), applied_on: isoDate(), year_name: year.name, documents: {} }).select().single());
    const documents = { ...Object.fromEntries(DOCS.map(([k]) => [k, 'missing'])), ...(saved.documents || {}) };
    for (const [k, el] of Object.entries(files)) {
      if (el.files[0]) documents[k] = await uploadDocument(`applications/${saved.id}/${k}-${el.files[0].name}`, el.files[0]);
    }
    must(await db.from('applications').update({ documents }).eq('id', saved.id));
    if (status === 'new') await logActivity(ctx.me, 'Admission', row.full_name, 'Application received');
    go(status === 'new' ? `AdminApplication.html?id=${saved.id}` : 'AdminAdmissions.html?view=adm-progress');
  };
  const draftBtn = btn('Save Draft', { onclick: () => busy(draftBtn, save('draft'), 'Draft saved').catch(() => {}) });
  const submitBtn = btn('Submit Application', { primary: true, onclick: () => busy(submitBtn, save('new')).catch(() => {}) });

  mount(ctx.main, h('div', { class: 'stack', style: 'max-width: 960px' },
    backLink('Back to admissions', 'AdminAdmissions.html'),
    pageHead(id ? `Application · ${a.full_name}` : 'New Application', 'Enter the applicant’s details. Required fields are marked *.', [btn('Cancel', { href: 'AdminAdmissions.html' }), draftBtn, submitBtn]),
    ...form.cards,
    card('Documents', h('div', { class: 'grid2' }, DOCS.map(([k, label]) => field(label + (a.documents?.[k] && a.documents[k] !== 'missing' ? ' · uploaded' : ''), files[k]))),
      h('p', { class: 'muted small', style: 'margin: 0' }, 'Documents can also be added later from the application.'))));
}

export function render(ctx) {
  if (ctx.page === 'AdminApplication') return detail(ctx);
  if (ctx.page === 'AdminNewApplication') return newApplication(ctx);
  return list(ctx);
}
