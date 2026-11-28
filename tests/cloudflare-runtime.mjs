// Isolated, in-memory workerd tests: actual D1/R2 bindings and mocked push service.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { localParts, nextHour, startOfToday, dueReminderSlot } from '../server/time.js';
import { parseIcs, specialDays, googleOccasions } from '../server/occasions.js';

const compiled = await build({
  stdin: {
    contents: `
  import { handle } from './server/api.js';
  const logError = console.error;
  console.error = (...args) => { if (!String(args[0]).includes('intentional test failure')) logError(...args); };
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : ['2026-10-24T03:35:00Z'])); }
    static now() { return new RealDate('2026-10-24T03:35:00Z').getTime(); }
  };
  export default { fetch(request, env, ctx) { return handle({ request, env, waitUntil: (p) => ctx.waitUntil(p) }); } };
`,
    resolveDir: process.cwd(),
    sourcefile: 'runtime-test-worker.js',
  },
  bundle: true,
  format: 'esm',
  write: false,
  platform: 'browser',
});
const script = compiled.outputFiles[0].text;
const opts = { modules: true, script, compatibilityDate: '2025-01-01', cf: false };
const instances = [];
const worker = (options) => {
  // No festival feed unless a test asks for one (the mocked outbound services only expect push/WhatsApp).
  const mf = new Miniflare(convertV4MiniflareOptions({ ...opts, ...options, bindings: { OCCASIONS_ICS_URL: '', ...options.bindings } }));
  instances.push(mf);
  return mf;
};
let assertions = 0;
async function call(mf, method, path, token, body, status = 200, headers = {}) {
  const res = await mf.dispatchFetch('http://localhost' + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(data)}`);
  assertions++;
  return data;
}
const setup = (mf) =>
  call(mf, 'POST', '/api/setup', null, { name: 'Test Admin', username: 'admin', password: 'password123' });
try {
  const missing = worker({});
  assert.match((await call(missing, 'GET', '/api/setup', null, undefined, 500)).error, /Missing DB.*README/);
  const noR2 = worker({ d1Databases: ['DB'] });
  const noR2Admin = await setup(noR2);
  for (const path of ['/api/files/1', '/api/logos/00000000-0000-0000-0000-000000000000.png']) {
    assert.match(
      (await call(noR2, 'GET', path, noR2Admin.token, undefined, 500)).error,
      /Missing FILES.*README/,
    );
  }
  const uploadMissing = await noR2.dispatchFetch('http://localhost/api/upload', {
    method: 'POST',
    headers: { Authorization: `Bearer ${noR2Admin.token}` },
    body: 'bytes',
  });
  assert.equal(uploadMissing.status, 500);
  assert.match((await uploadMissing.json()).error, /Missing FILES/);
  assert.match(
    (
      await call(
        noR2,
        'POST',
        '/api/clients',
        noR2Admin.token,
        { name: 'Logo', logo: 'data:image/png;base64,YQ==' },
        500,
      )
    ).error,
    /Missing FILES/,
  );
  // Cron must refuse even an empty header when the secret is unset.
  await call(noR2, 'POST', '/api/cron/hourly', null, {}, 403, { 'x-cron-key': '' });

  const pushCalls = [];
  const outboundService = async (request) => {
    const url = new URL(request.url);
    assert.equal(url.hostname, 'push.example.test');
    assert.ok(request.headers.get('Authorization')?.startsWith('vapid '));
    assert.ok((await request.arrayBuffer()).byteLength > 100);
    pushCalls.push(url.pathname);
    return new Response('gone', { status: Number(url.pathname.slice(5)) });
  };
  const mf = worker({
    d1Databases: ['DB'],
    r2Buckets: ['FILES'],
    bindings: { CRON_SECRET: 'runtime-only-secret' },
    outboundService,
  });
  const firstRun = await Promise.all(
    ['admin', 'other'].map(async (username) => {
      const response = await mf.dispatchFetch('http://localhost/api/setup', {
        method: 'POST',
        body: JSON.stringify({ name: 'Test Admin', username, password: 'password123' }),
      });
      return { status: response.status, data: await response.json() };
    }),
  );
  assert.deepEqual(firstRun.map((r) => r.status).sort(), [200, 400]);
  const admin = firstRun.find((r) => r.status === 200).data,
    a = admin.token;
  const db = await mf.getD1Database('DB');
  const stored = await db.prepare('SELECT password_hash FROM users WHERE id = ?').bind(admin.user.id).first();
  assert.match(stored.password_hash, /^pbkdf2\$50000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.match(a, /^[0-9a-f]{64}$/);
  const e = await call(mf, 'POST', '/api/users', a, {
    name: 'Employee',
    username: 'employee',
    password: 'password123',
  });
  const eLogin = await call(mf, 'POST', '/api/login', null, {
    username: 'employee',
    password: 'password123',
  });
  const et = eLogin.token;
  const task = await call(mf, 'POST', '/api/tasks', a, { title: 'Cron progress', assignees: [e.id] });
  await call(mf, 'POST', `/api/tasks/${task.id}/updates`, et, { text: 'Halfway', progress: 50 });
  await call(mf, 'POST', '/api/cron/hourly', null, {}, 403, { 'x-cron-key': 'wrong' });
  // Concurrent cron invocations claim one local slot and produce one digest.
  await Promise.all(
    Array.from({ length: 4 }, () =>
      call(mf, 'POST', '/api/cron/hourly', null, {}, 200, { 'x-cron-key': 'runtime-only-secret' }),
    ),
  );
  assert.equal(
    (await db.prepare("SELECT value FROM meta WHERE key = 'last_hourly'").first()).value,
    '2026-10-24 9',
  );
  assert.equal((await call(mf, 'GET', '/api/notifications', a)).filter((n) => n.type === 'digest').length, 1);
  await call(mf, 'POST', `/api/tasks/${task.id}/updates`, et, { text: 'Another update', progress: 60 });
  await call(mf, 'POST', '/api/cron/hourly', null, {}, 200, { 'x-cron-key': 'runtime-only-secret' });
  assert.equal(
    (await db.prepare('SELECT digested FROM task_updates ORDER BY id DESC LIMIT 1').first()).digested,
    0,
  );
  const digests = await Promise.all([
    call(mf, 'POST', '/api/updates/digest', a, {}),
    call(mf, 'POST', '/api/updates/digest', a, {}),
  ]);
  assert.deepEqual(digests.map((d) => d.sent).sort(), [0, 1]);
  await call(mf, 'POST', `/api/tasks/${task.id}/updates`, a, { text: 'Admin note', progress: 65 });
  assert.equal((await call(mf, 'POST', '/api/updates/digest', a, {})).sent, 0);

  // The automatic hourly fallback runs via waitUntil and reminds stale employees.
  await db.batch([
    db.prepare("DELETE FROM meta WHERE key = 'last_hourly'"),
    db
      .prepare("UPDATE task_updates SET created_at = '2026-10-24T01:00:00.000Z' WHERE task_id = ?")
      .bind(task.id),
  ]);
  await call(mf, 'GET', '/api/sync', a);
  // A subsequent query waits for the background job to complete, bounded to 5 s.
  const deadline = Date.now() + 5000;
  let reminders = [];
  while (Date.now() < deadline) {
    reminders = (
      await db.prepare("SELECT * FROM notifications WHERE user_id = ? AND type = 'reminder'").bind(e.id).all()
    ).results;
    if (reminders.length) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(reminders.length, 1);

  // D1 batches roll back all task fields/assignees when any statement fails.
  const before = await call(mf, 'GET', `/api/tasks/${task.id}`, a);
  await db
    .prepare(
      `CREATE TRIGGER reject_test_material BEFORE INSERT ON materials WHEN NEW.title = 'trigger-failure'
    BEGIN SELECT RAISE(ABORT, 'intentional test failure'); END`,
    )
    .run();
  await call(
    mf,
    'PATCH',
    `/api/tasks/${task.id}`,
    a,
    {
      title: 'Must roll back',
      assignees: [admin.user.id],
      materials: [{ kind: 'link', title: 'trigger-failure', url: 'https://example.com' }],
    },
    500,
  );
  const after = await call(mf, 'GET', `/api/tasks/${task.id}`, a);
  assert.equal(after.title, before.title);
  assert.deepEqual(after.assignees, before.assignees);
  await call(
    mf,
    'POST',
    '/api/tasks',
    a,
    {
      title: 'No partial task',
      assignees: [e.id],
      materials: [{ kind: 'link', title: 'trigger-failure', url: 'https://example.com' }],
    },
    500,
  );
  assert.equal(
    (await db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE title = 'No partial task'").first()).n,
    0,
  );
  await db.prepare('DROP TRIGGER reject_test_material').run();

  // Keep the existing 1000-task list behavior below D1's parameter cap.
  for (let offset = 0; offset < 999; offset += 100) {
    await db.batch(
      Array.from({ length: Math.min(100, 999 - offset) }, (_, i) =>
        db
          .prepare('INSERT INTO tasks (title, created_at, updated_at) VALUES (?, ?, ?)')
          .bind(`Bulk ${offset + i}`, '2026-10-24T03:00:00.000Z', '2026-10-24T03:00:00.000Z'),
      ),
    );
  }
  assert.equal((await call(mf, 'GET', '/api/tasks?limit=1000', a)).length, 1000);
  const inserts = Array.from({ length: 25 }, (_, i) =>
    db
      .prepare(
        `INSERT INTO notifications (user_id, type, title, created_at) VALUES (?, 'test', ?, '2026-10-24T03:00:00.000Z')`,
      )
      .bind(e.id, `Backlog ${i}`),
  );
  await db.batch(inserts);
  let cursor = 0,
    seen = [];
  for (;;) {
    const page = await call(mf, 'GET', `/api/sync?n=${cursor}`, et);
    assert.ok(page.notifications.length <= 20);
    seen.push(...page.notifications);
    if (!page.notifications.length || page.notifications.at(-1).id === page.last_id) break;
    cursor = page.notifications.at(-1).id;
  }
  assert.equal(seen.filter((n) => n.type === 'test').length, 25);

  // R2 enforces actual material size; downloads and cascade deletion use R2 keys.
  const bucket = await mf.getR2Bucket('FILES');
  const key = 'files/00000000-0000-0000-0000-000000000001';
  await bucket.put(key, 'actual bytes');
  const withFile = await call(mf, 'POST', `/api/tasks/${task.id}/materials`, a, {
    materials: [{ kind: 'file', key, name: 'test.txt', size: 9999 }],
  });
  assert.equal(withFile.materials[0].size, 12);
  await call(mf, 'DELETE', `/api/materials/${withFile.materials[0].id}`, a);
  assert.equal(await bucket.head(key), null);
  const client = await call(mf, 'POST', '/api/clients', a, {
    name: 'Delete cascade',
    logo: 'data:image/png;base64,YQ==',
  });
  await bucket.put(key, 'actual bytes');
  const child = await call(mf, 'POST', '/api/tasks', a, {
    title: 'Child',
    client_id: client.id,
    assignees: [e.id],
    materials: [{ kind: 'file', key, name: 'test.txt' }],
  });
  const note = await call(mf, 'POST', '/api/notes', et, { content: 'Note stays' });
  await db.prepare('UPDATE notes SET task_id = ? WHERE id = ?').bind(child.id, note.id).run();
  await call(mf, 'DELETE', `/api/clients/${client.id}`, a);
  assert.equal(await bucket.head(key), null);
  assert.equal(await bucket.head(`logos/${client.logo_key}`), null);
  // Profile photo: saved in R2, visible to teammates, replaced and removed cleanly.
  const withPhoto = (await call(mf, 'POST', '/api/me/photo', et, { photo: 'data:image/jpeg;base64,YQ==' })).user;
  assert.ok(await bucket.head(`logos/${withPhoto.photo_key}`));
  assert.equal((await call(mf, 'GET', '/api/users', et)).find((u) => u.id === e.id).photo_key, withPhoto.photo_key);
  await call(mf, 'POST', '/api/me/photo', et, { photo: 'data:text/html;base64,YQ==' }, 400);
  assert.equal((await call(mf, 'POST', '/api/me/photo', et, { photo: null })).user.photo_key, null);
  assert.equal(await bucket.head(`logos/${withPhoto.photo_key}`), null);
  assert.equal(await db.prepare('SELECT * FROM tasks WHERE id = ?').bind(child.id).first(), null);
  assert.equal(
    (await db.prepare('SELECT task_id FROM notes WHERE id = ?').bind(note.id).first()).task_id,
    null,
  );

  // Retire both 404 and 410 subscriptions after sending real encrypted Web Push.
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const p256dh = Buffer.from(await crypto.subtle.exportKey('raw', kp.publicKey)).toString('base64url');
  for (const status of [404, 410]) {
    const endpoint = `https://push.example.test/send${status}`;
    await call(mf, 'POST', '/api/push/subscribe', et, {
      subscription: {
        endpoint,
        keys: { p256dh, auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url') },
      },
    });
    await call(mf, 'PATCH', `/api/tasks/${task.id}`, a, { assignees: [e.id], title: `Push ${status}` });
    const until = Date.now() + 5000;
    let sub;
    do {
      sub = await db
        .prepare('SELECT endpoint FROM push_subscriptions WHERE endpoint = ?')
        .bind(endpoint)
        .first();
      if (!sub) break;
      await new Promise((r) => setTimeout(r, 20));
    } while (Date.now() < until);
    assert.equal(sub, null, `Expired ${status} subscription must be removed`);
  }
  assert.deepEqual(pushCalls, ['/send404', '/send410']);

  // A team task alerts its members, without alerting members of another team.
  const coder = await call(mf, 'POST', '/api/users', a, { name: 'Coder', username: 'coder', password: 'password123' });
  const coderLogin = await call(mf, 'POST', '/api/login', null, { username: 'coder', password: 'password123' });
  const teams = await call(mf, 'GET', '/api/teams', a);
  const design = teams.find((t) => t.name === 'Designing');
  const coding = teams.find((t) => t.name === 'Coding');
  await call(mf, 'PATCH', `/api/teams/${design.id}`, a, { members: [e.id] });
  await call(mf, 'PATCH', `/api/teams/${coding.id}`, a, { members: [coder.id] });
  const teamTask = await call(mf, 'POST', '/api/tasks', a, { title: 'Design team brief', team_id: design.id });
  const designAlerts = await call(mf, 'GET', '/api/notifications', et);
  const codingAlerts = await call(mf, 'GET', '/api/notifications', coderLogin.token);
  assert.ok(designAlerts.some((n) => n.task_id === teamTask.id && n.type === 'assigned' && n.body.includes('Designing team')));
  assert.ok(!codingAlerts.some((n) => n.task_id === teamTask.id));

  const oversized = await mf.dispatchFetch('http://localhost/api/upload', {
    method: 'POST',
    headers: { Authorization: `Bearer ${a}`, 'Content-Length': String(26 * 1024 * 1024) },
    body: new Uint8Array(26 * 1024 * 1024),
  });
  assert.equal(oversized.status, 413);
  await db.batch(
    ['2026-10-23T19:00:00.000Z', '2026-10-23T18:00:00.000Z'].map((at) =>
      db
        .prepare(
          "INSERT INTO tasks (title, status, completed_at, created_at, updated_at) VALUES ('Date boundary', 'done', ?, ?, ?)",
        )
        .bind(at, at, at),
    ),
  );
  const overview = await call(mf, 'GET', '/api/overview', a);
  assert.equal(overview.counts.done_today, 1);
  const schedule = await call(mf, 'GET', '/api/updates/schedule', a);
  assert.equal(schedule.next, '2026-10-24T04:30:00.000Z');

  // Work hours are interpreted in the configured zone, not the runtime's UTC hour.
  const outside = worker({ d1Databases: ['DB'], bindings: { CRON_SECRET: 'secret', TIMEZONE: 'Etc/UTC' } });
  await setup(outside);
  await call(outside, 'POST', '/api/cron/hourly', null, {}, 200, { 'x-cron-key': 'secret' });
  assert.equal(
    await (
      await outside.getD1Database('DB')
    )
      .prepare("SELECT value FROM meta WHERE key = 'last_hourly'")
      .first(),
    null,
  );

  // Two simultaneous demotions must leave one super admin.
  const second = await call(mf, 'POST', '/api/users', a, {
    name: 'Second Admin',
    username: 'second',
    password: 'password123',
    role: 'superadmin',
  });
  const secondLogin = await call(mf, 'POST', '/api/login', null, {
    username: 'second',
    password: 'password123',
  });
  const demotions = await Promise.all(
    [
      [admin.user.id, a],
      [second.id, secondLogin.token],
    ].map(async ([id, token]) => {
      const res = await mf.dispatchFetch(`http://localhost/api/users/${id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ role: 'employee' }),
      });
      return res.status;
    }),
  );
  assert.deepEqual(demotions.sort(), [200, 400]);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'superadmin'").first()).n, 1);

  // Task requests, permissions, WhatsApp, and the pre-slot cron check.
  const sends = [];
  const requestsWorker = worker({ d1Databases: ['DB'], bindings: { WAHA_URL: 'https://waha.example.test', CRON_SECRET: 'secret' },
    outboundService: async (request) => { sends.push({ url: request.url, body: await request.json() }); return new Response('{}', { status: 200 }); } });
  const owner = await setup(requestsWorker), ot = owner.token;
  const person = await call(requestsWorker, 'POST', '/api/users', ot, { name: 'Requester', username: 'requester', password: 'password123' });
  const other = await call(requestsWorker, 'POST', '/api/users', ot, { name: 'Other', username: 'unrelated', password: 'password123' });
  const pt = (await call(requestsWorker, 'POST', '/api/login', null, { username: 'requester', password: 'password123' })).token;
  const xt = (await call(requestsWorker, 'POST', '/api/login', null, { username: 'unrelated', password: 'password123' })).token;
  await call(requestsWorker, 'POST', '/api/me/phone', ot, { phone: '919876543210' });
  const rt = await call(requestsWorker, 'POST', '/api/tasks', ot, { title: 'Review me', assignees: [person.id] });
  await call(requestsWorker, 'POST', `/api/tasks/${rt.id}/requests`, xt, { to: [owner.user.id], kind: 'tag' }, 403);
  await call(requestsWorker, 'POST', `/api/tasks/${rt.id}/requests`, pt, { to: [], kind: 'tag' }, 400);
  const tagged = await call(requestsWorker, 'POST', `/api/tasks/${rt.id}/requests`, pt, { to: [owner.user.id], kind: 'review', note: 'Please inspect' });
  const req = tagged.requests[0];
  assert.ok((await call(requestsWorker, 'GET', '/api/notifications', ot)).some((n) => n.type === 'request' && n.task_id === rt.id));
  await call(requestsWorker, 'POST', `/api/requests/${req.id}/answer`, pt, { answer: 'good' }, 403);
  await call(requestsWorker, 'POST', `/api/tasks/${rt.id}/requests`, pt, { to: [other.id], kind: 'tag', assign: true });
  assert.ok((await call(requestsWorker, 'GET', `/api/tasks/${rt.id}`, pt)).assignees.some((u) => u.id === other.id));
  await call(requestsWorker, 'POST', `/api/tasks/${rt.id}/complete`, pt, {});
  assert.equal((await call(requestsWorker, 'POST', `/api/requests/${req.id}/answer`, ot, { answer: 'redo', reply: 'Fix it' })).status, 'in_progress');
  await call(requestsWorker, 'POST', `/api/requests/${req.id}/answer`, ot, { answer: 'good' }, 400);
  assert.ok((await call(requestsWorker, 'GET', '/api/notifications', pt)).some((n) => n.type === 'request_answer' && n.task_id === rt.id));
  await call(requestsWorker, 'POST', '/api/cron/hourly', null, {}, 200, { 'x-cron-key': 'secret' });
  assert.equal((await call(requestsWorker, 'GET', '/api/notifications', xt)).filter((n) => n.type === 'reminder').length, 0);
  for (const [clock, expected] of [['11:58', null], ['11:59', '11:59'], ['14:00', '11:59'], ['15:00', '15:00'], ['18:30', '18:00'], ['22:00', null]]) assert.equal(dueReminderSlot(clock), expected);
  assert.equal(sends.filter((s) => s.url.includes('sendText') && s.body.text?.includes('Please inspect') && s.body.text.includes(`/#/task/${rt.id}`)).length, 1);
  const mt = await call(requestsWorker, 'POST', '/api/tasks', ot, { title: 'Move to team', assignees: [person.id] });
  await call(requestsWorker, 'POST', `/api/tasks/${mt.id}/team`, xt, { team_id: 1 }, 403);
  await call(requestsWorker, 'POST', `/api/tasks/${mt.id}/team`, pt, {}, 400);
  const team = await call(requestsWorker, 'POST', '/api/teams', ot, { name: 'Move team', members: [other.id] });
  const moved = await call(requestsWorker, 'POST', `/api/tasks/${mt.id}/team`, pt, { team_id: team.id });
  assert.equal(moved.team_id, team.id);
  assert.ok(moved.assignees.some((u) => u.id === person.id));
  assert.ok(moved.assignees.some((u) => u.id === other.id));
  assert.ok((await call(requestsWorker, 'GET', '/api/notifications', xt)).some((n) => n.type === 'assigned' && n.task_id === mt.id));

  // Festival calendar: ICS parsing, built-in days, defaults, resync keeps choices, 7/3/0-day reminders.
  let ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20261031', 'UID:diwali@google.com', 'DESCRIPTION:Public holiday\\nlong',
    ' er text', 'SUMMARY:Diwali/Deepavali', 'END:VEVENT', 'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20261027', 'UID:holi@google.com', 'SUMMARY:Holi', 'END:VEVENT',
    'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20261024', 'UID:mesadi@google.com', 'SUMMARY:Mesadi', 'END:VEVENT',
    'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20261104', 'UID:eid@google.com', 'SUMMARY:Ramzan I', ' d (tentative)', 'END:VEVENT',
    'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20261027', 'UID:navratri@google.com', 'SUMMARY:First Day of Sharad Navratri', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  assert.deepEqual(parseIcs(ics).map((e) => [e.title, e.date]).slice(0, 4), [['Diwali/Deepavali', '2026-10-31'], ['Holi', '2026-10-27'], ['Mesadi', '2026-10-24'], ['Ramzan Id', '2026-11-04']]);
  const sd = Object.fromEntries(specialDays(2027).map((d) => [d.title, d.date]));
  assert.equal(sd["Mother's Day"], '2027-05-09'); assert.equal(sd["Father's Day"], '2027-06-20'); assert.equal(sd['Friendship Day'], '2027-08-01');
  assert.equal(sd["Engineers' Day"], '2027-09-15'); assert.equal(sd["International Men's Day"], '2027-11-19');
  assert.equal(googleOccasions(parseIcs(ics), '2026-01-01', '2026-12-31').find((o) => o.title === 'Dhanteras').date, '2026-10-29');
  const fsends = [];
  const fest = worker({ d1Databases: ['DB'], bindings: { WAHA_URL: 'https://waha.example.test', CRON_SECRET: 'secret', TIMEZONE: 'Pacific/Kiritimati', OCCASIONS_ICS_URL: 'https://ics.example.test/india.ics' },
    outboundService: async (request) => {
      if (request.url.startsWith('https://ics.example.test/')) return new Response(ics, { status: 200 });
      fsends.push(await request.json()); return new Response('{}', { status: 200 });
    } });
  const fo = await setup(fest), ft = fo.token;
  await call(fest, 'POST', '/api/me/phone', ft, { phone: '919876500000' });
  await call(fest, 'POST', '/api/occasions/sync', ft, {});
  let cal = await call(fest, 'GET', '/api/occasions', ft);
  const byTitle = (t) => cal.occasions.find((o) => o.title === t);
  assert.equal(cal.companies.length, 11);
  assert.equal(cal.companies[0].name, 'NAFTec');
  assert.equal(byTitle('Diwali/Deepavali').enabled, true);
  assert.equal(byTitle('Mesadi').enabled, false); // minor festivals start off
  assert.equal(byTitle("Children's Day").date, '2026-11-14');
  await call(fest, 'PATCH', `/api/occasions/${byTitle('Holi').id}`, ft, { enabled: false });
  const custom = await call(fest, 'POST', '/api/occasions', ft, { title: 'Company anniversary', date: '2026-10-24' });
  await call(fest, 'POST', `/api/occasions/${custom.id}/posts`, ft, { companies: cal.companies.map((c) => c.id), done: true });
  // Mesadi (today) switched on with 10 of 11 posts done → "today" reminder naming only Subhashri.
  await call(fest, 'PATCH', `/api/occasions/${byTitle('Mesadi').id}`, ft, { enabled: true });
  await call(fest, 'POST', `/api/occasions/${byTitle('Mesadi').id}/posts`, ft, { companies: cal.companies.slice(0, 10).map((c) => c.id), done: true });
  // Eid moves to a new date with a new UID: one Eid row remains and keeps its ticks.
  await call(fest, 'POST', `/api/occasions/${byTitle('Ramzan Id').id}/posts`, ft, { companies: [cal.companies[0].id], done: true });
  ics = ics.replace('DTSTART;VALUE=DATE:20261104\r\nUID:eid@google.com', 'DTSTART;VALUE=DATE:20261105\r\nUID:eid-moved@google.com');
  await call(fest, 'DELETE', `/api/occasions/${byTitle('Diwali/Deepavali').id}`, ft, undefined, 403); // Google days are turned off, not deleted
  await call(fest, 'POST', '/api/occasions/sync', ft, {});
  cal = await call(fest, 'GET', '/api/occasions', ft);
  assert.equal(byTitle('Holi').enabled, false); // resync keeps the user's choice
  const eids = cal.occasions.filter((o) => o.title === 'Ramzan Id');
  assert.deepEqual(eids.map((o) => [o.date, o.done.length]), [['2026-11-05', 1]]);
  assert.equal(cal.occasions.find((o) => o.id === custom.id).done.length, 11);
  await call(fest, 'POST', '/api/cron/hourly', null, {}, 200, { 'x-cron-key': 'secret' });
  await call(fest, 'POST', '/api/cron/hourly', null, {}, 200, { 'x-cron-key': 'secret' });
  const occ = (await call(fest, 'GET', '/api/notifications', ft)).filter((n) => n.type === 'occasion');
  // Today, 3 and 7 days: Holi is off, the anniversary is fully ticked; the second run sends nothing new.
  assert.deepEqual(occ.map((n) => n.title).sort(), ['Diwali/Deepavali is in 7 days: 11 posts pending', 'First Day of Sharad Navratri is in 3 days: 11 posts pending', 'Mesadi is today: 1 post pending']);
  assert.equal(occ.find((n) => n.title.startsWith('Mesadi')).body, 'Pending: Subhashri');
  assert.ok(fsends.some((x) => x.text?.includes('Diwali/Deepavali is in 7 days') && x.text.includes('NAFTec')));
  await call(fest, 'POST', '/api/post-companies', ft, { name: 'naftec' }, 400);
  // A real year has 100+ days; listing them must stay under D1's 100-variable limit.
  for (let i = 0; i < 70; i++) await call(fest, 'POST', '/api/occasions', ft, { title: `Day ${i}`, date: `2027-0${1 + (i % 9)}-1${i % 9}` });
  assert.ok((await call(fest, 'GET', '/api/occasions', ft)).occasions.length > 100);

  // Date boundaries, fractional UTC offsets, and daylight-saving transitions.
  for (const [zone, input, midnight, next] of [
    ['Asia/Kolkata', '2026-10-24T00:10:00Z', '2026-10-23T18:30:00.000Z', '2026-10-24T00:30:00.000Z'],
    ['Asia/Kathmandu', '2026-10-24T00:10:00Z', '2026-10-23T18:15:00.000Z', '2026-10-24T00:15:00.000Z'],
    ['America/New_York', '2026-03-08T06:50:00Z', '2026-03-08T05:00:00.000Z', '2026-03-08T07:00:00.000Z'],
    ['America/New_York', '2026-11-01T05:50:00Z', '2026-11-01T04:00:00.000Z', '2026-11-01T06:00:00.000Z'],
  ]) {
    assert.equal(startOfToday(zone, new Date(input)).toISOString(), midnight);
    assert.equal(nextHour(zone, new Date(input)).toISOString(), next);
    assert.equal(localParts(zone, new Date(next)).minute, '00');
  }
  console.log(
    `Passed ${assertions} isolated Workers API requests plus binding, concurrency, cron, rollback, R2, push, pagination, and timezone assertions.`,
  );
} finally {
  await Promise.all(instances.map((mf) => mf.dispose()));
}
