'use strict';
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const PRESENT = 'Present', NO = 'Absent, no reason', WHY = 'Absent, has a reason', EXCUSED = 'Excused';
const HALVES = [0, 0.5, 1, 1.5, 2, 2.5, 3];
let S = null;                 // what the server last read from the Excel file
let T = [];                   // every team, in exam order
let view = { tab: 0, find: '', pick: null };
let failed = '';              // last error shown to the person
let busy = 0;

// ---------- time, always Cairo
const cairo = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
function minutesOf(ms) { const p = Object.fromEntries(cairo.formatToParts(ms).map(x => [x.type, x.value])); return { day: `${p.year}-${p.month}-${p.day}`, m: +p.hour * 60 + +p.minute + p.second / 60 }; }
const clock = m => { m = Math.floor(m + 1e-6) % 1440; const h = Math.floor(m / 60); return `${(h + 11) % 12 + 1}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const parse = t => { const [h, m] = t.split(':'); return +h * 60 + +m; };

// ---------- timer and breaks belong to this browser, marks never do
function recall(key, empty) { try { return JSON.parse(localStorage.getItem(key)) ?? empty; } catch { return empty; } }
function remember(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* the clock still works until reload */ } }
let timer = recall('timer', null);          // { key, start, used } start = null when paused
let breaks = recall('breaks', {});          // { day, taken: { Asr: startMs | 'skip' } }
const used = t => (t.used + (t.start ? Date.now() - t.start : 0)) / 1000;
function setTimer(t) { timer = t; remember('timer', t); }

// ---------- marks
const isAbsent = s => s.status === NO || s.status === WHY;
const isDone = s => isAbsent(s) || s.status === EXCUSED || (s.project !== null && s.oral !== null);
const counted = s => !isAbsent(s) && s.project !== null && s.oral !== null;
const total = s => s.status === NO ? 0 : (s.project || 0) + (s.oral || 0) + (s.report || 0);
const showTotal = s => s.status === WHY ? 'Hold' : s.status || s.project !== null ? String(total(s)) : '–';
const show = v => v === null ? '–' : String(v);
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const TAGS = { [NO]: '<span class="tag red">No reason</span>', [WHY]: '<span class="tag yel">Has a reason</span>', [EXCUSED]: '<span class="tag gray">Excused</span>', [PRESENT]: '<span class="mut small">Present</span>' };

function take(state) {
  S = state;
  T = S.tabs.flatMap((tab, sec) => tab.teams.map(t => ({ ...t, sec, sheet: tab.sheet, tab: tab.name, key: `${sec + 1}-${t.n}`, done: t.students.every(isDone) })));
}
const current = () => T.find(t => timer && t.key === timer.key && !t.done) || T.find(t => !t.done);

async function call(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw Object.assign(new Error(data.error), { known: true });
  return data;
}
async function save(changes) {
  busy++;
  try { take(await call('/api/mark', { changes })); failed = ''; }
  catch (e) {
    failed = e.known ? e.message : 'The app has stopped, so that mark was not saved. Start it again with run.bat.';
    if (e.known) try { take(await call('/api/state')); } catch { /* the message above already explains */ }
  } finally { busy--; }
  draw();
}
const change = (t, s, field, value) => ({ sheet: t.sheet, row: s.row, name: s.name, field, value });

// ---------- the day: planned times, moved to real ones once the exam starts
function plan() {
  const L = S.config.session_minutes, B = S.config.break_minutes, now = minutesOf(Date.now()), live = isLive(now.day);
  if (breaks.day !== now.day) breaks = { day: now.day, taken: {} };
  const out = [], cur = current();
  let wait = S.prayers.map(([name, m]) => ({ name, m }));
  if (live) wait = wait.filter(p => breaks.taken[p.name] !== 'skip' && (breaks.taken[p.name] || p.m > now.m - 60));
  let at = 0, sec = -1;
  const rest = p => {
    const took = breaks.taken[p.name], start = live && took ? minutesOf(took).m : Math.max(p.m, at);
    out.push({ rest: p.name, sec: Math.max(sec, 0), at: start, len: B, over: live && start + B <= now.m });
    at = Math.max(at, start + B);
  };
  const markedAt = t => t.students.map(s => s.marked).filter(m => m.startsWith(now.day)).sort().at(-1) || '';
  // Once the exam is live, graded teams come first in the order they really happened.
  const order = live ? [...T.filter(t => t.done).sort((a, b) => markedAt(a).localeCompare(markedAt(b))), ...(cur ? [cur] : []), ...T.filter(t => !t.done && t !== cur)] : T;
  for (const t of order) {
    const opens = parse(S.config.section_starts[t.sec] || S.config.section_starts.at(-1));
    const real = live && t.done && markedAt(t);
    let start = sec !== t.sec ? Math.max(at, opens) : at;
    if (real) start = Math.max(at, parse(real.slice(11, 16)) - L);
    else if (live && !t.done) start = t === cur && timer?.key === t.key ? now.m - used(timer) / 60 : Math.max(start, now.m);
    while (wait.length && wait[0].m <= start && !(real && !(breaks.taken[wait[0].name] && minutesOf(breaks.taken[wait[0].name]).m <= start)) && !(live && t === cur && timer?.key === t.key && !breaks.taken[wait[0].name])) { rest(wait.shift()); if (!real) start = Math.max(start, at); }
    sec = t.sec;
    const len = t === cur && live ? Math.max(L, now.m - start) : L;
    out.push({ team: t, sec, at: start, len, state: t.done ? 'done' : t === cur ? 'now' : 'wait' });
    at = start + len;
  }
  return { items: out.sort((a, b) => a.at - b.at), now: now.m, live, end: at };
}
const isLive = day => (timer && timer.key && !T.find(t => t.key === timer.key)?.done && minutesOf(timer.began).day === day) || T.some(t => t.students.some(s => s.marked.startsWith(day)));

function breakBar(p) {
  if (!p.live) return '';
  const running = Object.entries(breaks.taken).find(([, v]) => v !== 'skip' && Date.now() - v < S.config.break_minutes * 60000);
  if (running) {
    const left = S.config.break_minutes * 60 - (Date.now() - running[1]) / 1000;
    return `<div class="break"><span><b class="strong">${running[0]} break</b>, <span id="left">${mmss(left)}</span> left</span><button class="quiet" id="endbreak" data-do="skip" data-v="${running[0]}">End break now</button></div>`;
  }
  const due = S.prayers.find(([n, m]) => !breaks.taken[n] && m <= p.now && m > p.now - 60);
  return due ? `<div class="break"><span><b class="strong">${due[0]} was at ${clock(due[1])}.</b> Take the ${S.config.break_minutes} minute break after this team.</span><span class="group"><button class="quiet" id="skipbreak" data-do="skip" data-v="${due[0]}">Skip</button><button class="go" id="startbreak" data-do="break" data-v="${due[0]}">Start break</button></span></div>` : '';
}

// ---------- screens
const mmss = s => { const a = Math.floor(Math.abs(s)); return (s <= -1 ? '+' : '') + Math.floor(a / 60) + ':' + String(a % 60).padStart(2, '0'); };
const link = t => `#session-${esc(t.key)}`;
const press = (on, text, attrs, cls = '') => `<button class="${cls}" aria-pressed="${on}" ${attrs}>${text}</button>`;

function side(p, page) {
  const review = T.flatMap(t => t.students).filter(isAbsent).length;
  $('nav').innerHTML = [['dashboard', 'Dashboard'], ['session', 'Session'], ['schedule', 'Schedule'], ['grades', 'Grades']]
    .map(([id, name]) => `<a href="#${id}" ${page === id ? 'aria-current="page"' : ''}>${name}${id === 'grades' && review ? `<span>${review} to review</span>` : ''}</a>`).join('');
  const first = p.items.findIndex(x => x.state === 'now'), rows = first < 0 ? [] : p.items.slice(first).filter(x => !x.over).slice(0, 9);
  $('queue').innerHTML = rows.length ? `<div class="head">Queue, ${esc(S.tabs[rows[0].sec].name)}</div>` + rows.map(x => x.rest
    ? `<div class="q rest"><time>${clock(x.at)}</time>${x.rest} break</div>`
    : `<a class="q ${x.state}" href="${link(x.team)}"><time>${clock(x.at)}</time>Team ${esc(x.team.n)}</a>`).join('') : '<div class="head">Every team is finished</div>';
}

function dashboard(p) {
  const done = T.filter(t => t.done).length, cur = current(), next = T.filter(t => !t.done && t !== cur)[0], left = T.length - done;
  const from = Math.floor(p.items[0].at / 60) * 60, to = Math.max(p.end, p.live && p.now < p.end + 60 ? p.now : 0), x = m => (m - from) / (to - from) * 100 + '%';
  const pinned = p.now > from && p.now < to, hours = [];
  for (let h = from; h < to; h += 60) hours.push(`<div class="h" style="left:${x(h)}">${pinned && Math.abs(h - p.now) < 35 ? '' : (h / 60 + 11) % 12 + 1}</div>`);
  const cells = p.items.map(i => `<div class="c ${i.rest ? 'rest' : i.state}" style="left:${x(i.at)};width:${i.len / (to - from) * 100}%" title="${i.rest ? i.rest + ' break' : esc(i.team.tab + ', Team ' + i.team.n)}, ${clock(i.at)}">${i.rest ? '<span></span>' : `<a href="${link(i.team)}">${esc(i.team.n)}</a>`}</div>${i.rest ? `<div class="under" style="left:${x(i.at + i.len / 2)}">${i.rest}</div>` : ''}`).join('');
  const secs = S.tabs.map((tab, n) => { const i = p.items.find(i => i.team && i.sec === n); return i ? `<div class="sec" style="left:${x(i.at)}">${esc(tab.name)}</div>` : ''; }).join('');
  const got = T.flatMap(t => t.students.filter(counted)), marks = got.map(s => s.project + s.oral), rated = T.filter(t => t.students.some(counted));
  const bins = []; for (let v = 0; v <= 7; v += 0.5) bins.push([v, marks.filter(m => m === v).length]);
  const tall = Math.max(...bins.map(b => b[1])), unit = tall > 13 ? Math.ceil(tall / 13) : 1;
  const away = T.flatMap(t => t.students.filter(isAbsent).map(s => [t, s]));
  return `${breakBar(p)}<div class="row"><div><h1>${done} of ${T.length} teams finished</h1><p class="mut">${!left ? 'All sessions are done. Reports and absences are left.' : `${left} still to go. The last session ends at about ${clock(p.end)}.`}</p></div>
${cur ? `<div class="group"><div style="text-align:right;margin-right:8px"><div class="strong">Team ${esc(cur.n)} ${timer?.key === cur.key ? 'in session' : 'is next'}</div><div class="mut">${esc(cur.tab)}${next ? `, then Team ${esc(next.n)}` : ''}</div></div><a class="go" href="${link(cur)}">Open session</a></div>` : '<a class="go" href="#grades">Review grades</a>'}</div>
<section class="day" aria-label="Exam day"><div>${hours.join('')}${cells}${secs}${pinned ? `<div class="pin" style="left:${x(p.now)}">${clock(p.now)}</div>` : ''}</div></section>
<div class="charts"><section><h2>Marks so far</h2>${got.length ? `<p class="mut">${unit > 1 ? `One dot per ${unit} students` : 'One dot per student'}, out of 7. Average ${mean(marks).toFixed(1)}.</p>
<div class="plot dots">${bins.map(([v, n]) => `<div title="${v} of 7: ${n} ${n === 1 ? 'student' : 'students'}">${'<i></i>'.repeat(Math.ceil(n / unit))}</div>`).join('')}</div><div class="ticks">${bins.map(([v]) => `<span>${v % 1 ? '' : v}</span>`).join('')}</div>` : '<div class="empty">Marks show here after the first student is graded.</div>'}</section>
<section><h2>Team averages</h2>${rated.length ? `<p class="mut"><span class="key" style="--k:#2747d4">Project, out of 4</span><span class="key" style="--k:#8fa6f3">Oral, out of 3</span></p>
<div class="plot bars">${rated.map(t => { const c = t.students.filter(counted), a = mean(c.map(s => s.project)), o = mean(c.map(s => s.oral)); return `<div title="${esc(t.tab)}, Team ${esc(t.n)}: project ${+a.toFixed(1)}, oral ${o.toFixed(1)}"><i class="o" style="height:${o / 7 * 100}%"></i><i class="p" style="height:${a / 7 * 100}%"></i></div>`; }).join('')}</div>
<div class="ticks">${rated.map((t, i) => `<span>${rated.length > 26 && i % 2 ? '' : esc(t.n)}</span>`).join('')}</div><div class="names">${S.tabs.map((tab, n) => { const c = rated.filter(t => t.sec === n).length; return c ? `<span style="flex:${c} 1 0">${esc(tab.name)}</span>` : ''; }).join('')}</div>` : '<div class="empty">Each team gets a bar here once it is graded.</div>'}</section></div>
<section style="margin-top:32px"><div class="row"><h2>Absences to review</h2>${away.length ? '<a href="#grades-review">Review in Grades</a>' : ''}</div>${away.length ? `<div class="list" style="margin-top:6px">${away.map(([t, s]) => `<a href="#grades-review" data-pick="${t.sec}:${s.row}"><span style="font-weight:500">${esc(s.name)}</span><span class="mut">${esc(t.tab)}, Team ${esc(t.n)}</span><span>${TAGS[s.status]}</span></a>`).join('')}</div>` : '<p class="mut">Nobody is marked absent.</p>'}</section>`;
}

function session(p, key) {
  const t = T.find(t => t.key === key) || current() || T.at(-1), item = p.items.find(i => i.team === t);
  const own = timer?.key === t.key, left = S.config.session_minutes * 60 - (own ? used(timer) : 0), running = own && timer.start;
  const project = t.students.find(s => s.project !== null)?.project ?? null;
  const missing = t.students.filter(s => !isDone(s) && s.oral === null).map(s => s.name), next = T.find(x => !x.done && x !== t);
  const at = `data-team="${esc(t.key)}"`;
  const status = failed || (project === null && t.students.some(s => !isAbsent(s) && s.status !== EXCUSED) ? 'The team still needs a project mark.' : missing.length ? `Still needs an oral mark: ${missing.map(esc).join(', ')}.` : 'All marks are in the Excel sheet. The report is graded later.');
  return `${breakBar(p)}<div class="row"><div><h1>Team ${esc(t.n)}</h1><p class="mut">${esc(t.tab)}, ${clock(item.at)} to ${clock(item.at + S.config.session_minutes)}</p></div>
<div class="group"><div id="clock" class="clock ${left < 60 ? 'late' : ''}" role="timer">${mmss(left)}</div><button class="${running || t.done ? 'quiet' : 'go'}" id="toggle" data-do="toggle" ${at}>${running ? 'Pause' : own && timer.used ? 'Resume' : 'Start'}</button><button class="quiet" id="restart" data-do="restart" ${at} ${own ? '' : 'disabled'}>Restart</button></div></div>
<div class="track"><div id="bar" class="${left < 60 ? 'late' : ''}" style="width:${Math.max(0, left / S.config.session_minutes / 0.6)}%"></div></div>
<section class="row" style="margin-top:28px"><div><h2>Project</h2><p class="mut">Whole team, out of 4</p></div><div class="group"><span class="mut">Not working</span><div class="seg" role="group" aria-label="Project mark">${[0, 1, 2, 3, 4].map(v => press(project === v, v, `id="p${v}" data-do="project" data-v="${v}" ${at} style="width:52px"`)).join('')}</div><span class="mut">Working</span></div></section>
<section style="margin-top:32px"><div class="row" style="padding-bottom:10px;border-bottom:1px solid var(--line)"><h2>Oral</h2><span class="mut">Each student, out of 3</span></div>
${t.students.map((s, i) => `<div class="stu"><div class="who"><div>${esc(s.name)}</div><div class="mut small">${esc(s.id) || 'No ID in the sheet'}</div></div>
<div class="seg" role="group" aria-label="Attendance for ${esc(s.name)}">${[[PRESENT, 'plain'], [NO, 'red'], [WHY, 'yel']].map(([v, c], k) => press(s.status === v || (k === 0 && (!s.status || s.status === EXCUSED)), v, `id="a${i}${k}" data-do="status" data-i="${i}" data-v="${v}" ${at}`, c)).join('')}</div>
<div class="oral">${s.status === WHY ? `<input id="why${i}" aria-label="Reason for ${esc(s.name)}" placeholder="Reason, if you know it" maxlength="1000" value="${esc(s.reason)}" data-text="reason" data-i="${i}" ${at}>` : s.status === NO ? '<span class="mut">Counts as 0 until you review it.</span>' : `<div class="seg" role="group" aria-label="Oral mark for ${esc(s.name)}">${HALVES.map(v => press(s.oral === v, v, `id="o${i}-${v * 2}" data-do="oral" data-i="${i}" data-v="${v}" ${at}`)).join('')}</div>`}</div>
<div class="sum">${s.status === WHY ? '<b>Hold</b>' : `<b>${s.status === NO ? 0 : s.oral === null || s.project === null ? '–' : s.project + s.oral}</b><span class="mut"> / 7</span>`}</div></div>`).join('')}</section>
<label class="field" for="note" style="margin-top:28px">Team note<input id="note" maxlength="1000" value="${esc(t.note)}" data-text="note" data-i="0" ${at}></label>
<div class="row" style="margin-top:20px"><div class="${failed ? 'late' : 'mut'}" role="status">${failed ? esc(failed) : status}</div>${next ? `<button class="go" id="next" data-do="next" data-v="${esc(next.key)}" ${t.done ? '' : 'disabled'}>Go to Team ${esc(next.n)}</button>` : '<a class="go" href="#dashboard">Back to dashboard</a>'}</div>`;
}

function schedule(p) {
  const px = 3.15, L = S.config;
  const lanes = S.tabs.map((tab, n) => {
    const items = p.items.filter(i => i.sec === n), teams = items.filter(i => i.team);
    if (!teams.length) return '';
    const from = items[0].at, end = Math.max(...items.map(i => i.at + i.len)), hours = [];
    for (let h = Math.ceil(from / 60) * 60; h <= end; h += 60) hours.push(`<div class="hr" style="top:${(h - from) * px}px">${clock(h).replace(':00', '')}</div>`);
    return `<section><div class="row"><h2>${esc(tab.name)}</h2><span class="mut">${teams.length} teams, ${clock(teams[0].at)} to ${clock(teams.at(-1).at + teams.at(-1).len)}</span></div><div class="lane" style="height:${(end - from) * px + 4}px">${hours.join('')}${items.map(i => {
      const c = i.team?.students.filter(counted) || [], note = i.rest ? `${L.break_minutes} min` : i.state === 'done' ? (c.length ? 'Average ' + mean(c.map(s => s.project + s.oral)).toFixed(1) : 'Absent') : i.state === 'now' ? (timer?.key === i.team.key ? 'In session' : 'Next') : '';
      const inner = `<span>${i.rest ? i.rest + ' break' : `Team ${esc(i.team.n)}`}</span><span class="small">${note}</span><span class="small">${clock(i.at)}</span>`;
      return `<div class="b ${i.rest ? 'rest' : i.state}" style="top:${(i.at - from) * px}px;height:${i.len * px}px">${i.rest ? `<div>${inner}</div>` : `<a href="${link(i.team)}" title="${esc(i.team.students.map(s => s.name).join(', '))}">${inner}</a>`}</div>`;
    }).join('')}</div></section>`;
  }).join('');
  return `<div class="row"><div><h1>Schedule</h1><p class="mut">${mmss(L.session_minutes * 60)} per team. A ${L.break_minutes} minute prayer break starts when the session in progress ends.</p></div><div class="mut small">Cairo today: ${S.prayers.map(([n, m]) => `${n} ${clock(m)}`).join(', ')}</div></div><div class="lanes">${lanes}</div>`;
}

function grades() {
  const all = T.flatMap(t => t.students.map(s => ({ t, s, id: `${t.sec}:${s.row}` })));
  const tabs = [...S.tabs.map((tab, n) => [tab.name, r => r.t.sec === n]), ['To review', r => isAbsent(r.s)], ['No report mark', r => r.s.report === null && !isAbsent(r.s)]];
  view.tab = Math.min(view.tab, tabs.length - 1);
  const find = view.find.trim().toLowerCase(), rows = all.filter(r => find ? (r.s.name + ' ' + r.s.id).toLowerCase().includes(find) : tabs[view.tab][1](r));
  const cur = all.find(r => r.id === view.pick) || rows[0];
  const step = (name, field, max) => { const v = cur.s[field], b = (d, sign, word) => `<button class="quiet" id="${field}${word}" data-do="step" data-f="${field}" data-v="${v === null ? (d > 0 ? 0.5 : 0) : Math.min(max, Math.max(0, v + d))}" aria-label="${word} ${name.toLowerCase()} mark" ${v !== null && (d > 0 ? v >= max : v <= 0) ? 'disabled' : ''}>${sign}</button>`; return `<div class="step"><div>${name} <span class="mut" style="display:inline">/ ${max}</span></div><span>${b(-0.5, '&minus;', 'Lower')}<b>${show(v)}</b>${b(0.5, '+', 'Raise')}</span></div>`; };
  return `<h1>Grades</h1><p class="mut" style="margin-bottom:18px">Project 4, oral 3, report 3. Every change goes straight to the Excel sheet.</p>
<div class="group"><div class="seg" role="group" aria-label="Show">${tabs.map(([name, keep], i) => press(!find && view.tab === i, `${esc(name)} (${all.filter(keep).length})`, `id="tab${i}" data-do="tab" data-v="${i}"`, 'plain')).join('')}</div><input id="find" type="search" aria-label="Find a student by name or ID" placeholder="Find a name or ID" value="${esc(view.find)}"></div>
<div class="split"><div class="wide">${rows.length ? `<table><thead><tr><th scope="col">Student</th><th scope="col">Team</th><th scope="col" class="n">Project</th><th scope="col" class="n">Oral</th><th scope="col" class="n">Report</th><th scope="col" class="n">Total</th><th scope="col">Attendance</th></tr></thead><tbody>${rows.map(({ t, s, id }) => `<tr class="${id === cur.id ? 'on' : ''}"><th scope="row"><button id="r${id}" data-do="pick" data-v="${id}">${esc(s.name)}</button></th><td class="mut">${find || view.tab >= S.tabs.length ? esc(t.tab) + ', ' : ''}Team ${esc(t.n)}</td><td class="n">${show(s.project)}</td><td class="n">${show(s.oral)}</td><td class="n">${show(s.report)}</td><td class="n">${showTotal(s)}</td><td>${TAGS[s.status] || '<span class="mut small">Not marked</span>'}</td></tr>`).join('')}</tbody></table>` : `<div class="empty">${find ? 'No student matches that name or ID.' : 'Nobody is in this list.'}</div>`}</div>
${cur ? `<section class="panel" aria-label="Change marks"><h2>${esc(cur.s.name)}</h2><p class="mut">${esc(cur.t.tab)}, Team ${esc(cur.t.n)}${cur.s.id ? ', ' + esc(cur.s.id) : ''}</p>
<fieldset><legend>Attendance</legend>${[PRESENT, NO, WHY, EXCUSED].map((v, k) => `<label class="pick"><input type="radio" name="att" id="k${k}" data-status="${v}" ${cur.s.status === v ? 'checked' : ''}>${v === EXCUSED ? 'Excused, reason accepted' : v}</label>`).join('')}</fieldset>
<label class="field" for="reason" style="margin-bottom:12px">Reason<input id="reason" maxlength="1000" placeholder="Medical note, travel" value="${esc(cur.s.reason)}"></label>
${step('Project', 'project', 4)}${step('Oral', 'oral', 3)}${step('Report', 'report', 3)}
${cur.t.students.length > 1 ? `<button class="quiet" id="share" data-do="share" style="width:100%;margin-top:6px" ${cur.s.report === null ? 'disabled' : ''}>Give this report mark to the whole team</button>` : ''}
<div class="total"><span>Total</span><span><b>${showTotal(cur.s)}</b> <span class="mut">/ 10</span></span></div></section>` : ''}</div>`;
}

let drawn = '';
function draw() {
  if (!S) return;
  const [page, ...rest] = (location.hash.slice(1) || 'dashboard').split('-'), key = rest.join('-');
  if (page === 'grades' && key === 'review') { view.tab = S.tabs.length; view.find = ''; history.replaceState(null, '', '#grades'); }
  const p = plan(), name = { dashboard, session, schedule, grades }[page] ? page : 'dashboard';
  side(p, name);
  const html = name === 'session' ? session(p, key) : name === 'grades' ? grades() : name === 'schedule' ? schedule(p) : dashboard(p);
  if (html !== drawn) {  // keep focus and half-typed text when the screen is redrawn
    const el = document.activeElement, id = el?.id, typing = el?.tagName === 'INPUT' && el.type !== 'radio' && $('main').contains(el) ? [el.value, el.selectionStart, el.dataset.team] : null;
    $('main').innerHTML = html; drawn = html;
    const back = id && $(id);
    if (back && $('main').contains(back)) { back.focus({ preventScroll: true }); if (typing && typing[2] === back.dataset.team) { back.value = typing[0]; back.setSelectionRange(typing[1], typing[1]); } }
  }
  document.title = name === 'session' ? $('main').querySelector('h1').textContent : 'Exam desk';
  $('notice').textContent = failed && name !== 'session' ? failed : S.waiting ? 'The Excel file is busy, so the latest marks are waiting. Finish typing in Excel or close it, and they save by themselves.' : '';
}

function picked() {
  const all = T.flatMap(t => t.students.map(s => ({ t, s, id: `${t.sec}:${s.row}` })));
  return all.find(r => r.id === view.pick) || all.find(r => r.id === $('main').querySelector('tr.on button')?.dataset.v);
}
document.addEventListener('click', e => {
  const jump = e.target.closest('[data-pick]'); if (jump) view.pick = jump.dataset.pick;
  const b = e.target.closest('[data-do]'); if (!b || b.disabled) return;
  const v = b.dataset.v, t = T.find(t => t.key === b.dataset.team), s = t?.students[b.dataset.i];
  switch (b.dataset.do) {
    case 'project': return save(t.students.map(s => change(t, s, 'project', +v)));
    case 'oral': return save([change(t, s, 'oral', +v), ...(s.status ? [] : [change(t, s, 'status', PRESENT)])]);
    case 'status': return save([change(t, s, 'status', v), ...(v !== PRESENT && s.oral !== null ? [change(t, s, 'oral', null)] : [])]);
    case 'toggle': setTimer(timer?.key !== t.key ? { key: t.key, start: Date.now(), used: 0, began: Date.now() } : timer.start ? { ...timer, used: used(timer) * 1000, start: null } : { ...timer, start: Date.now() }); return draw();
    case 'restart': setTimer({ key: t.key, start: Date.now(), used: 0, began: Date.now() }); return draw();
    case 'next': setTimer(null); location.hash = 'session-' + v; return window.scrollTo(0, 0);
    case 'break': if (timer?.start) setTimer({ ...timer, used: used(timer) * 1000, start: null }); breaks.taken[v] = Date.now(); remember('breaks', breaks); return draw();
    case 'skip': breaks.taken[v] = 'skip'; remember('breaks', breaks); return draw();
    case 'tab': view.tab = +v; view.find = ''; view.pick = null; return draw();
    case 'pick': view.pick = v; return draw();
    case 'step': { const r = picked(); view.pick = r.id; return save([change(r.t, r.s, b.dataset.f, +v), ...(r.s.status ? [] : [change(r.t, r.s, 'status', PRESENT)])]); }
    case 'share': { const r = picked(); view.pick = r.id; return save(r.t.students.map(s => change(r.t, s, 'report', r.s.report))); }
  }
});
document.addEventListener('change', e => {
  const el = e.target;
  if (el.dataset.status) { const r = picked(); view.pick = r.id; save([change(r.t, r.s, 'status', el.dataset.status)]); }
  if (el.id === 'reason') { const r = picked(); view.pick = r.id; save([change(r.t, r.s, 'reason', el.value.trim())]); }
  if (el.dataset.text) { const t = T.find(t => t.key === el.dataset.team); save([change(t, t.students[el.dataset.i], el.dataset.text, el.value.trim())]); }
});
document.addEventListener('input', e => { if (e.target.id === 'find') { view.find = e.target.value; view.pick = null; draw(); } });
$('open').onclick = () => call('/api/open', {}).catch(() => { failed = 'The Excel file could not be opened from here. Open it from its folder.'; draw(); });
addEventListener('hashchange', () => { failed = ''; draw(); });

async function poll() {
  if (busy) return;
  try {
    const next = await call('/api/state');
    if (busy) return;
    if (failed.startsWith('The app has stopped')) failed = '';
    take(next);
  } catch { failed = 'The app has stopped. Start it again with run.bat.'; if (!S) $('notice').textContent = failed; }
  const el = document.activeElement;
  if (!(el?.tagName === 'INPUT' && el.type !== 'radio')) draw();
}
setInterval(poll, 2000);
setInterval(() => {
  if (!S) return;
  const c = $('clock'), key = c && $('toggle').dataset.team;
  if (c && timer?.key === key) {
    const left = S.config.session_minutes * 60 - used(timer);
    c.textContent = mmss(left); $('bar').style.width = Math.max(0, left / S.config.session_minutes / 0.6) + '%';
    c.classList.toggle('late', left < 60); $('bar').classList.toggle('late', left < 60);
  }
}, 250);
poll();
