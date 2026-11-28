// Festival calendar: upcoming festivals and special days, a month grid, and a per-occasion company checklist
// (tick each company once its post is made). app.js passes its helpers in via registerCalendar().
let A;

const pad = (n) => String(n).padStart(2, '0');
const parse = (ymd) => new Date(`${ymd}T00:00:00`);
const ymdOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const daysUntil = (today, ymd) => Math.round((parse(ymd) - parse(today)) / 86400000);
const fmtLong = (ymd) => parse(ymd).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const whenText = (n) => (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n < 0 ? `${A.plural(-n, 'day')} ago` : `In ${n} days`);

function progress(o, companies) {
  const done = o.done.filter((t) => companies.some((c) => c.id === t.company_id)).length;
  return { done, total: companies.length, all: companies.length > 0 && done >= companies.length };
}
function occasionRow(o, d) {
  const p = progress(o, d.companies), n = daysUntil(d.today, o.date), dt = parse(o.date);
  const tone = !o.enabled ? '' : p.all ? 'green' : n <= 3 ? 'red' : n <= 7 ? 'amber' : '';
  return `<div class="occ ${o.enabled ? '' : 'off'}" data-act="openOccasion" data-id="${o.id}" role="button" tabindex="0">
    <div class="occ-date"><b>${dt.getDate()}</b><span>${dt.toLocaleDateString(undefined, { month: 'short' })}</span></div>
    <div class="grow"><div class="occ-title"><b class="ellipsis">${A.esc(o.title)}</b>${o.enabled ? '' : '<span class="tag">Off</span>'}${o.source === 'custom' ? '<span class="tag brand">Added</span>' : ''}</div>
      <div class="occ-sub"><span class="${tone}">${whenText(n)}</span>${o.enabled ? `<span>·</span><span>${p.all ? 'All posts done' : `${p.done}/${p.total} posts done`}</span>` : ''}</div>
      ${o.enabled && !p.all ? `<div class="wl-bar"><i style="width:${p.total ? Math.round((p.done / p.total) * 100) : 0}%"></i></div>` : ''}</div>
    ${p.all && o.enabled ? `<span class="occ-ok">${A.ic('check')}</span>` : ''}</div>`;
}
function monthGrid(d) {
  const [y, m] = (A.S.ui.calMonth || d.today.slice(0, 7)).split('-').map(Number);
  const first = new Date(y, m - 1, 1), start = new Date(y, m - 1, 1 - ((first.getDay() + 6) % 7)); // weeks start Monday
  const byDay = {};
  for (const o of d.occasions) if (o.enabled || A.S.ui.calOff) (byDay[o.date] ||= []).push(o);
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const day = new Date(start); day.setDate(start.getDate() + i);
    const key = ymdOf(day), list = byDay[key] || [];
    cells.push(`<button type="button" class="cal-day ${day.getMonth() !== m - 1 ? 'out' : ''} ${key === d.today ? 'today' : ''} ${list.length ? 'has' : ''}"
      ${list.length ? `data-act="openOccasion" data-id="${list[0].id}" title="${A.esc(list.map((o) => o.title).join(', '))}"` : 'disabled'}>
      <span>${day.getDate()}</span>${list.slice(0, 2).map((o) => `<i class="${progress(o, d.companies).all ? 'done' : ''} ${o.enabled ? '' : 'off'}">${A.esc(o.title)}</i>`).join('')}
      ${list.length > 2 ? `<em>+${list.length - 2}</em>` : ''}</button>`);
  }
  return `<section class="panel"><div class="panel-head"><h2>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
      <button class="icon-btn sm" data-act="calMonth" data-v="-1" aria-label="Previous month">${A.ic('back')}</button>
      <button class="btn sm ghost" data-act="calMonth" data-v="0">Today</button>
      <button class="icon-btn sm" data-act="calMonth" data-v="1" aria-label="Next month" style="transform:scaleX(-1)">${A.ic('back')}</button></div>
    <div class="cal"><div class="cal-week">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => `<span>${w}</span>`).join('')}</div>
      <div class="cal-grid">${cells.join('')}</div></div></section>`;
}
function companiesPanel(d) {
  return `<section class="panel"><div class="panel-head"><h2>Companies we post for</h2><span class="small muted">${d.companies.length}</span></div>
    <div class="co-list">${d.companies.map((c) => `<span class="co">${A.esc(c.name)}${A.isAdmin() ? `<button type="button" data-act="delPostCompany" data-id="${c.id}" data-name="${A.esc(c.name)}" aria-label="Remove ${A.esc(c.name)}">${A.ic('x')}</button>` : ''}</span>`).join('')}</div>
    ${A.isAdmin() ? `<form class="row co-add" data-submit="addPostCompany"><input class="input" name="name" data-keep="co-name" placeholder="Add a company" maxlength="80" required><button class="btn">${A.ic('plus')} Add</button></form>` : ''}</section>`;
}
function html(d) {
  const upcoming = d.occasions.filter((o) => o.date >= d.today && (o.enabled || A.S.ui.calOff)).slice(0, 40);
  const soon = d.occasions.filter((o) => o.enabled && o.date >= d.today && daysUntil(d.today, o.date) <= 7 && !progress(o, d.companies).all);
  return `<div class="ov">
    ${soon.length ? `<div class="banner amber"><div class="ico">${A.ic('bell')}</div><div class="grow"><b>${A.plural(soon.length, 'occasion')} this week with posts pending</b>
      <div class="small muted">${soon.map((o) => `${A.esc(o.title)} (${whenText(daysUntil(d.today, o.date)).toLowerCase()})`).join(' · ')}</div></div></div>` : ''}
    <div class="ov-cols">
      <section class="panel ov-main"><div class="panel-head line"><h2>Upcoming</h2>
        <label class="small muted row" style="gap:6px;cursor:pointer"><input type="checkbox" data-on-change="calOff" ${A.S.ui.calOff ? 'checked' : ''}> Show turned-off days</label></div>
        ${upcoming.length ? `<div class="occ-list">${upcoming.map((o) => occasionRow(o, d)).join('')}</div>` : A.empty('calendar', 'Nothing coming up', 'Festivals and special days appear here once the calendar syncs.', A.isAdmin() ? `<button class="btn" data-act="syncOccasions">Sync now</button>` : '')}</section>
      <div class="ov-side">${monthGrid(d)}${companiesPanel(d)}</div>
    </div></div>`;
}

// The occasion sheet: reminders on/off, and a checklist of companies.
async function openOccasion(id) {
  const m = A.openModal({ title: 'Festival', body: '<div class="empty"><div class="spinner" style="margin:auto"></div></div>' });
  m.data.occasionId = Number(id);
  m.refresh = async () => {
    const d = await A.api('GET', '/api/occasions');
    const o = d.occasions.find((x) => x.id === Number(id));
    if (!o) { A.closeModalObj(m); A.toast('That day is outside the calendar window', 'bad'); return; }
    const p = progress(o, d.companies), done = new Set(o.done.map((t) => t.company_id)), n = daysUntil(d.today, o.date);
    m.setTitle(o.title);
    m.setBody(`<div class="occ-head"><div><b>${fmtLong(o.date)}</b><div class="small muted">${whenText(n)} · ${o.source === 'google' ? 'Google holiday calendar' : o.source === 'builtin' ? 'Special day' : 'Added by your team'}</div></div>
        <span class="chip ${p.all ? 'green' : ''}">${p.done}/${p.total} done</span></div>
      <label class="occ-switch"><input type="checkbox" data-on-change="occasionEnabled" ${o.enabled ? 'checked' : ''}>
        <span class="grow"><b>We post for this day</b><span class="small muted">${o.enabled ? 'Reminders 7 days before, 3 days before and on the day, until every company is ticked.' : 'Turned off: no reminders for this day.'}</span></span></label>
      <div class="row between" style="margin:18px 0 8px"><span class="label">Posts done</span>
        <button type="button" class="link-btn" data-act="occasionAll" data-v="${p.all ? 0 : 1}">${p.all ? 'Clear all' : 'Tick all'}</button></div>
      <div class="co-check">${d.companies.map((c) => {
    const t = o.done.find((x) => x.company_id === c.id);
    return `<label class="co-item"><input type="checkbox" data-on-change="occasionTick" value="${c.id}" ${done.has(c.id) ? 'checked' : ''}>
          <span class="grow">${A.esc(c.name)}${t ? `<span class="tiny faint">${A.esc(t.done_by_name || '')}</span>` : ''}</span></label>`;
  }).join('')}</div>`);
    m.setFoot(o.source === 'custom' && A.isAdmin() ? `<button type="button" class="btn danger" data-act="delOccasion">${A.ic('trash')} Delete day</button><span class="grow"></span><button type="button" class="btn" data-act="closeModal">Done</button>` : '<button type="button" class="btn" data-act="closeModal">Done</button>');
  };
  await m.refresh();
}
async function tick(el, companies, done) {
  const m = A.modalOf(el);
  await A.api('POST', `/api/occasions/${m.data.occasionId}/posts`, { companies, done });
  await m.refresh(); A.scheduleRefresh();
}

export function registerCalendar(helpers) {
  A = helpers;
  A.VIEWS.calendar = {
    title: () => 'Festival calendar',
    sub: () => 'Festivals and special days. Tick each company once its post is done.',
    action: () => (A.isAdmin() ? { label: 'Add day', act: 'addOccasion' } : null),
    load: () => A.api('GET', '/api/occasions'),
    html,
  };
  Object.assign(A.ACT, {
    openOccasion: (el) => openOccasion(el.dataset.id),
    calMonth(el) {
      const d = A.cur().data, v = Number(el.dataset.v);
      const [y, mo] = (A.S.ui.calMonth || d.today.slice(0, 7)).split('-').map(Number);
      const next = new Date(y, mo - 1 + v, 1);
      A.S.ui.calMonth = v ? `${next.getFullYear()}-${pad(next.getMonth() + 1)}` : d.today.slice(0, 7);
      A.paint();
    },
    occasionAll: (el) => tick(el, [...el.closest('.modal').querySelectorAll('[data-on-change="occasionTick"]')].map((i) => Number(i.value)), el.dataset.v === '1'),
    async delOccasion(el) {
      const m = A.modalOf(el);
      if (!(await A.ask('Delete this day from the calendar?', { ok: 'Delete', danger: true }))) return;
      await A.api('DELETE', `/api/occasions/${m.data.occasionId}`);
      A.closeModalObj(m); A.toast('Day deleted', 'ok'); A.scheduleRefresh();
    },
    addOccasion() {
      A.openModal({ title: 'Add a day', form: 'addOccasion', body: `<label class="field"><span>Name</span><input class="input" name="title" required maxlength="120" placeholder="e.g. Plastofab anniversary"></label>
        <label class="field"><span>Date</span><input class="input" type="date" name="date" required></label>
        <div class="small muted">Reminders go out 7 days before, 3 days before and on the day.</div>`,
      foot: `<button type="button" class="btn" data-act="closeModal">Cancel</button><button class="btn primary">${A.ic('plus')} Add day</button>` });
    },
    async syncOccasions() { await A.api('POST', '/api/occasions/sync', {}); A.toast('Calendar synced', 'ok'); A.scheduleRefresh(); },
    async delPostCompany(el) {
      if (!(await A.ask(`Remove ${el.dataset.name} from the list? Its ticks on past festivals are removed too.`, { ok: 'Remove', danger: true }))) return;
      await A.api('DELETE', `/api/post-companies/${el.dataset.id}`); A.scheduleRefresh();
    },
  });
  Object.assign(A.CHANGE, {
    calOff(el) { A.S.ui.calOff = el.checked; A.paint(); },
    occasionTick: (el) => tick(el, [Number(el.value)], el.checked),
    async occasionEnabled(el) {
      const m = A.modalOf(el);
      await A.api('PATCH', `/api/occasions/${m.data.occasionId}`, { enabled: el.checked });
      await m.refresh(); A.scheduleRefresh();
    },
  });
  Object.assign(A.SUBMIT, {
    async addOccasion(f, m) {
      const o = await A.api('POST', '/api/occasions', { title: f.title.value, date: f.date.value });
      A.closeModalObj(m); A.toast('Day added', 'ok'); A.scheduleRefresh(); openOccasion(o.id);
    },
    async addPostCompany(f) {
      await A.api('POST', '/api/post-companies', { name: f.name.value });
      f.reset(); A.toast('Company added', 'ok'); A.scheduleRefresh();
    },
  });
  return { openOccasion };
}
