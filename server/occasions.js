// Festival & special-day calendar for social-media posts. Festivals come from Google's public India holiday feed,
// special days (Men's Day, Engineers' Day…) from the built-in list below. Each occasion has a tick list of the
// companies we post for; reminders go out 7 days, 3 days and on the day until every company is ticked.

export const OCCASIONS_SCHEMA = `;
CREATE TABLE IF NOT EXISTS occasions (
  id INTEGER PRIMARY KEY, uid TEXT NOT NULL UNIQUE, source TEXT NOT NULL CHECK (source IN ('google','builtin','custom')),
  title TEXT NOT NULL, date TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS occasions_date ON occasions(date);
CREATE TABLE IF NOT EXISTS post_companies (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS occasion_posts (
  occasion_id INTEGER NOT NULL REFERENCES occasions(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES post_companies(id) ON DELETE CASCADE,
  done_by INTEGER REFERENCES users(id) ON DELETE SET NULL, done_at TEXT NOT NULL,
  PRIMARY KEY (occasion_id, company_id)
);
INSERT INTO post_companies (name, sort, created_at)
  SELECT column1, column2, datetime('now') FROM (VALUES ('NAFTec',1),('Sujalaam',2),('Plastofab',3),('Tejan',4),('Steelcon',5),
    ('RP Industries',6),('E-Incarnation',7),('Spitmaan',8),('Chempump',9),('Tinita',10),('Subhashri',11))
  WHERE NOT EXISTS (SELECT 1 FROM meta WHERE key = 'post_companies_seeded');
INSERT OR IGNORE INTO meta (key, value) VALUES ('post_companies_seeded', '1')`;

export const GOOGLE_INDIA_ICS = 'https://calendar.google.com/calendar/ical/en.indian%23holiday%40group.v.calendar.google.com/public/basic.ics';

// Google festivals that start switched on; everything else from the feed starts off (can be switched on).
const MAIN_FESTIVALS = new Set(['New Year\'s Day', 'Makar Sankranti', 'Republic Day', 'Maha Shivaratri', 'Holi', 'Rama Navami', 'Mahavir Jayanti',
  'Ambedkar Jayanti', 'Independence Day', 'Raksha Bandhan', 'Janmashtami', 'Ganesh Chaturthi', 'First Day of Sharad Navratri',
  'Mahatma Gandhi Jayanti', 'Dussehra', 'Diwali/Deepavali', 'Bhai Duj', 'Christmas', 'Ramzan Id', 'Guru Nanak Jayanti']);

// Special days not in Google's feed. [title, month-day or rule, on by default]
// Rules: 'n:weekday:month' = nth weekday (0 = Sunday) of a month, e.g. Mother's Day = 2nd Sunday of May.
const SPECIAL_DAYS = [
  ['National Youth Day', '01-12', false], ['Army Day', '01-15', false], ['National Girl Child Day', '01-24', false],
  ['World Cancer Day', '02-04', false], ['Valentine\'s Day', '02-14', false], ['National Science Day', '02-28', false],
  ['National Safety Day', '03-04', true], ['International Women\'s Day', '03-08', true], ['World Consumer Rights Day', '03-15', false],
  ['World Water Day', '03-22', false], ['World Health Day', '04-07', false], ['Earth Day', '04-22', false], ['World Book Day', '04-23', false],
  ['Labour Day', '05-01', true], ['Gujarat Day', '05-01', false], ['National Technology Day', '05-11', false], ['Mother\'s Day', '2:0:5', true],
  ['World Environment Day', '06-05', true], ['Father\'s Day', '3:0:6', true], ['International Yoga Day', '06-21', true], ['MSME Day', '06-27', false],
  ['National Doctors\' Day', '07-01', true], ['CA Day', '07-01', false], ['Friendship Day', '1:0:8', true],
  ['Teachers\' Day', '09-05', true], ['Hindi Diwas', '09-14', false], ['Engineers\' Day', '09-15', true], ['World Tourism Day', '09-27', false],
  ['World Food Day', '10-16', false], ['World Quality Day', '2:4:11', false], ['Children\'s Day', '11-14', true],
  ['International Men\'s Day', '11-19', true], ['Constitution Day', '11-26', false], ['National Energy Conservation Day', '12-14', false],
];

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// All-day events of an iCalendar file → [{ uid, title, date }].
export function parseIcs(text) {
  const lines = String(text).replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out = [];
  let ev = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') ev = {};
    else if (line === 'END:VEVENT') { if (ev?.uid && ev.title && ev.date) out.push(ev); ev = null; }
    else if (ev) {
      const i = line.indexOf(':');
      if (i < 0) continue;
      const key = line.slice(0, i).split(';')[0], value = line.slice(i + 1);
      if (key === 'UID') ev.uid = value;
      else if (key === 'SUMMARY') ev.title = value.replace(/\\([,;\\])/g, '$1').replace(/\s*\(tentative\)$/i, '').trim();
      else if (key === 'DTSTART') { const m = /^(\d{4})(\d{2})(\d{2})/.exec(value); if (m) ev.date = `${m[1]}-${m[2]}-${m[3]}`; }
    }
  }
  return out;
}

// Built-in special days for one year → [{ uid, title, date, enabled }].
export function specialDays(year) {
  return SPECIAL_DAYS.map(([title, when, on]) => {
    let date;
    if (when.includes(':')) {
      const [nth, weekday, month] = when.split(':').map(Number);
      const first = new Date(Date.UTC(year, month - 1, 1));
      date = ymd(new Date(Date.UTC(year, month - 1, 1 + ((weekday - first.getUTCDay() + 7) % 7) + (nth - 1) * 7)));
    } else date = `${year}-${when}`;
    return { uid: `builtin:${slug(title)}:${year}`, title, date, enabled: on };
  });
}

// Google events in the window, plus Dhanteras (2 days before Diwali) and Gujarati New Year (Govardhan Puja day).
export function googleOccasions(events, from, to) {
  const list = events.filter((e) => e.date >= from && e.date <= to)
    .map((e) => ({ uid: `google:${e.uid}`, title: e.title, date: e.date, enabled: MAIN_FESTIVALS.has(e.title) }));
  for (const e of list.filter((x) => x.title === 'Diwali/Deepavali'))
    list.push({ uid: `google:dhanteras:${e.date}`, title: 'Dhanteras', date: addDays(e.date, -2), enabled: true });
  for (const e of list.filter((x) => x.title === 'Govardhan Puja'))
    list.push({ uid: `google:gujarati-new-year:${e.date}`, title: 'Gujarati New Year', date: e.date, enabled: true });
  return list;
}

export function registerOccasions(h) {
  const { route, all, get, run, stmt, batch, fail, str, now, isAdmin, adminIds, notify, broadcast, TIMEZONE, localParts, env } = h;
  const today = () => { const p = localParts(TIMEZONE); return `${p.year}-${p.month}-${p.day}`; };
  // Claims a once-a-day job; parallel isolates race on the same row and only one wins.
  const claimDay = async (key, value) => (await run(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE meta.value != excluded.value', key, value,
  )).meta.changes === 1;

  // New occasions get their default on/off; existing ones keep the user's choice and ticks (only title/date refresh).
  async function upsert(items) {
    const t = now();
    for (let i = 0; i < items.length; i += 50)
      await batch(items.slice(i, i + 50).map((o) => stmt(
        `INSERT INTO occasions (uid, source, title, date, enabled, created_at) VALUES (?,?,?,?,?,?)
         ON CONFLICT(uid) DO UPDATE SET title = excluded.title, date = excluded.date`,
        o.uid, o.uid.split(':')[0], o.title, o.date, o.enabled ? 1 : 0, t,
      )));
  }
  // Google gives a moved event (e.g. a tentative Eid) a new UID. Days that left the feed are removed; when the same
  // festival now sits within 5 days, its on/off choice and ticks move to the new date first.
  async function prune(list, from, to) {
    const keep = new Set(list.map((o) => o.uid));
    const rows = await all("SELECT * FROM occasions WHERE source = 'google' AND date >= ? AND date <= ?", from, to);
    const stale = rows.filter((o) => !keep.has(o.uid));
    if (!stale.length || list.length < (rows.length - stale.length) / 2) return; // a truncated feed must not wipe the calendar
    for (const o of stale) {
      const moved = rows.find((n) => keep.has(n.uid) && n.title === o.title && Math.abs(daysBetween(o.date, n.date)) <= 5);
      await batch([
        ...(moved ? [stmt('UPDATE occasions SET enabled = ? WHERE id = ?', o.enabled, moved.id),
          stmt('INSERT OR IGNORE INTO occasion_posts (occasion_id, company_id, done_by, done_at) SELECT ?, company_id, done_by, done_at FROM occasion_posts WHERE occasion_id = ?', moved.id, o.id)] : []),
        stmt('DELETE FROM occasions WHERE id = ?', o.id),
      ]);
    }
  }
  // Once a day: built-in days for this year and next, then Google's feed (set OCCASIONS_ICS_URL="" to skip it).
  async function syncOccasions(force = false) {
    const day = today();
    if (!force && !(await claimDay('last_occasion_sync', day))) return;
    const year = Number(day.slice(0, 4)), from = addDays(day, -31), to = addDays(day, 400);
    await upsert([...specialDays(year), ...specialDays(year + 1)].filter((o) => o.date >= from && o.date <= to));
    const url = env.OCCASIONS_ICS_URL ?? GOOGLE_INDIA_ICS;
    if (!url) return;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = googleOccasions(parseIcs(await res.text()), from, to);
      await upsert(list);
      await prune(list, from, to);
    } catch (err) {
      console.error('Festival calendar sync failed', err);
      if (!force) await run("DELETE FROM meta WHERE key = 'last_occasion_sync'"); // retry on the next tick
    }
  }

  const companies = () => all('SELECT id, name FROM post_companies ORDER BY sort, name COLLATE NOCASE');
  // Adds each occasion's ticks. Ticks are read by date range (D1 allows only 100 bound variables per query).
  async function decorate(list) {
    if (!list.length) return list;
    const dates = list.map((o) => o.date).sort();
    const ticks = await all(`SELECT p.occasion_id, p.company_id, p.done_at, u.name AS done_by_name FROM occasion_posts p
      JOIN occasions o ON o.id = p.occasion_id LEFT JOIN users u ON u.id = p.done_by WHERE o.date >= ? AND o.date <= ?`, dates[0], dates.at(-1));
    for (const o of list) { o.enabled = !!o.enabled; o.done = ticks.filter((t) => t.occasion_id === o.id); }
    return list;
  }

  // Reminders from 10:00 local time, 7 days before, 3 days before and on the day, while any company is still unticked.
  async function runOccasionReminders() {
    const p = localParts(TIMEZONE), day = `${p.year}-${p.month}-${p.day}`;
    if (Number(p.hour) < 10 || !(await claimDay('last_occasion_reminder', day))) return;
    const list = await all('SELECT * FROM occasions WHERE enabled = 1 AND date IN (?,?,?) ORDER BY date, title', day, addDays(day, 3), addDays(day, 7));
    if (!list.length) return;
    const everyCompany = await companies();
    // Admins plus whoever is in the team board named "Designing".
    const designers = await all("SELECT m.user_id AS id FROM team_members m JOIN teams t ON t.id = m.team_id WHERE t.name = 'Designing' COLLATE NOCASE");
    const to = [...(await adminIds()), ...designers.map((d) => d.id)];
    for (const o of list) {
      const done = new Set((await all('SELECT company_id FROM occasion_posts WHERE occasion_id = ?', o.id)).map((r) => r.company_id));
      const pending = everyCompany.filter((c) => !done.has(c.id));
      if (!pending.length) continue;
      const left = daysBetween(day, o.date);
      const title = `${o.title} ${left === 0 ? 'is today' : `is in ${left} days`}: ${pending.length} post${pending.length > 1 ? 's' : ''} pending`;
      await notify(to, { type: 'occasion', title, body: `Pending: ${pending.map((c) => c.name).join(', ')}`, url: `/#/calendar/${o.id}`, whatsapp: true });
    }
  }

  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  const one = async (id) => (await decorate([await get('SELECT * FROM occasions WHERE id = ?', id)]))[0];
  const find = async (id) => (await get('SELECT * FROM occasions WHERE id = ?', Number(id))) || fail(404, 'Day not found');

  route('GET', '/api/occasions', async ({ url }) => {
    const from = url.searchParams.get('from') || addDays(today(), -31), to = url.searchParams.get('to') || addDays(today(), 400);
    if (!isDate(from) || !isDate(to)) fail(400, 'Invalid dates');
    return {
      today: today(),
      companies: await companies(),
      occasions: await decorate(await all('SELECT * FROM occasions WHERE date >= ? AND date <= ? ORDER BY date, title COLLATE NOCASE', from, to)),
    };
  });
  route('POST', '/api/occasions', async ({ user, body }) => {
    if (!isAdmin(user)) fail(403, 'Only admins can add days');
    const title = str(body.title, 120);
    if (!title) fail(400, 'Give the day a name');
    if (!isDate(body.date)) fail(400, 'Choose a date');
    const { meta } = await run('INSERT INTO occasions (uid, source, title, date, enabled, created_at) VALUES (?,?,?,?,1,?)',
      `custom:${crypto.randomUUID()}`, 'custom', title, body.date, now());
    await broadcast();
    return await one(meta.last_row_id);
  });
  // Anyone can switch a day on/off; only admins can rename or move a day they added.
  route('PATCH', '/api/occasions/:id', async ({ user, body, params }) => {
    const o = await find(params.id);
    if (('title' in body || 'date' in body) && (o.source !== 'custom' || !isAdmin(user))) fail(403, 'Only days you added can be edited');
    if ('date' in body && !isDate(body.date)) fail(400, 'Choose a date');
    await run('UPDATE occasions SET enabled = ?, title = ?, date = ? WHERE id = ?',
      'enabled' in body ? (body.enabled ? 1 : 0) : o.enabled, 'title' in body ? str(body.title, 120) || o.title : o.title, body.date || o.date, o.id);
    await broadcast();
    return await one(o.id);
  });
  route('DELETE', '/api/occasions/:id', async ({ user, params }) => {
    const o = await find(params.id);
    if (o.source !== 'custom' || !isAdmin(user)) fail(403, 'Only days you added can be deleted; turn others off instead');
    await run('DELETE FROM occasions WHERE id = ?', o.id);
    await broadcast();
    return { ok: true };
  });
  // Tick or untick companies: { companies: [ids], done: true|false }
  route('POST', '/api/occasions/:id/posts', async ({ user, body, params }) => {
    const o = await find(params.id);
    const ids = [...new Set((Array.isArray(body.companies) ? body.companies : []).map(Number).filter(Boolean))];
    if (!ids.length) fail(400, 'Choose a company');
    await batch(ids.map((cid) => (body.done
      ? stmt('INSERT OR IGNORE INTO occasion_posts (occasion_id, company_id, done_by, done_at) SELECT ?, id, ?, ? FROM post_companies WHERE id = ?', o.id, user.id, now(), cid)
      : stmt('DELETE FROM occasion_posts WHERE occasion_id = ? AND company_id = ?', o.id, cid))));
    await broadcast();
    return await one(o.id);
  });
  route('POST', '/api/post-companies', async ({ user, body }) => {
    if (!isAdmin(user)) fail(403, 'Only admins can change the company list');
    const name = str(body.name, 80);
    if (!name) fail(400, 'Enter a company name');
    if (await get('SELECT 1 FROM post_companies WHERE name = ? COLLATE NOCASE', name)) fail(400, 'That company is already in the list');
    await run('INSERT INTO post_companies (name, sort, created_at) VALUES (?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM post_companies), ?)', name, now());
    await broadcast();
    return await companies();
  });
  route('DELETE', '/api/post-companies/:id', async ({ user, params }) => {
    if (!isAdmin(user)) fail(403, 'Only admins can change the company list');
    await run('DELETE FROM post_companies WHERE id = ?', Number(params.id));
    await broadcast();
    return await companies();
  });
  route('POST', '/api/occasions/sync', async ({ user }) => {
    if (!isAdmin(user)) fail(403, 'Only admins can refresh the calendar');
    await syncOccasions(true);
    return { ok: true };
  });

  return { syncOccasions, runOccasionReminders };
}
