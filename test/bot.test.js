// Startet den Worker lokal (wrangler dev, eigene Test-Datenbank) und spielt die Abläufe gegen ein nachgebautes Discord durch.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const PORT = 8799;
const APP = '1574700107566284830';
const GUILD = '100000000000000001';
const FORUM = '200000000000000001';
const TEXT = '200000000000000002';
const TEAM = '300000000000000001';
const BOSS = '400000000000000001';
const NIKE = '400000000000000002';
const LENA = '400000000000000003';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicHex = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const members = {
  [NIKE]: { user: { id: NIKE, username: 'nike01', global_name: 'Nike' }, nick: null, roles: [] },
  [LENA]: { user: { id: LENA, username: 'lena01', global_name: 'Lena' }, nick: 'Lena K.', roles: [] },
  [APP]: { user: { id: APP, username: 'bot', bot: true }, nick: null, roles: ['300000000000000009'] },
};

/* ----------------------- nachgebautes Discord ---------------------- */

const calls = [];
const waiting = new Map(); // Interaktions-Token → resolve
let failThreads = false;
let forumDeny = '0';
const threads = {};
let nextId = 500000000000000001n;

function fakeDiscord(method, path, body) {
  const [, kind, id, sub, subId] = path.split('/');
  if (kind === 'webhooks') return waiting.get(sub)?.(body), {};
  if (kind === 'guilds' && sub === 'roles') {
    return [
      { id: GUILD, permissions: '0' },
      { id: TEAM, permissions: '0' },
      { id: '300000000000000009', permissions: '326417599488' },
    ];
  }
  if (kind === 'guilds' && sub === 'members') return members[subId];
  if (method === 'POST' && sub === 'threads') {
    if (failThreads) return [403, { code: 50013, message: 'Missing Permissions' }];
    const thread = { id: String(nextId++), name: body.name, guild_id: GUILD };
    threads[thread.id] = { ...thread, message: body.message };
    return thread;
  }
  if (method === 'POST' && sub === 'messages') return { id: String(nextId++) };
  if (threads[id]) {
    if (method === 'DELETE') return delete threads[id], {};
    if (method === 'PATCH' && sub === 'messages') threads[id].message = body;
    else if (method === 'PATCH') Object.assign(threads[id], body);
    return threads[id];
  }
  if (method === 'PATCH') return {};
  const overwrites = [{ id: GUILD, type: 0, allow: '0', deny: forumDeny }];
  if (id === FORUM) return { id, type: 15, guild_id: GUILD, flags: 16, available_tags: [{ id: '7' }], permission_overwrites: overwrites };
  if (id === TEXT) return { id, type: 0, guild_id: GUILD };
}

const discord = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : undefined;
  calls.push({ method: req.method, path: req.url, body, auth: req.headers.authorization });
  const result = fakeDiscord(req.method, req.url, body) ?? [404, { code: 10003, message: 'Unknown Channel' }];
  const [status, data] = Array.isArray(result) && typeof result[0] === 'number' ? result : [200, result];
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
});

/* ------------------------- Interaktionen --------------------------- */

let counter = 0;
async function send(payload, { signature } = {}) {
  const body = JSON.stringify(payload);
  const timestamp = '1766400000';
  return fetch(`http://127.0.0.1:${PORT}/`, {
    method: 'POST',
    headers: {
      'x-signature-timestamp': timestamp,
      'x-signature-ed25519': signature ?? sign(null, Buffer.from(timestamp + body), privateKey).toString('hex'),
    },
    body,
  });
}

/** Schickt eine Interaktion; bei verzögerter Antwort wird auf das Endergebnis gewartet. */
async function interact(type, data, { roles = [TEAM], permissions = '0', message } = {}) {
  const token = `tok${++counter}`;
  const final = new Promise((r) => waiting.set(token, r));
  const res = await send({
    type,
    token,
    application_id: APP,
    guild_id: GUILD,
    channel_id: TEXT,
    member: { user: { id: BOSS, username: 'boss' }, roles, permissions },
    data,
    message,
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  return json.type === 5 || json.type === 6 ? { type: json.type, data: await final } : json;
}
const command = (name, opts) => interact(2, { name }, opts);
const click = (custom_id, opts) => interact(3, { custom_id }, opts);
const choose = (custom_id, value) => interact(3, { custom_id, values: [value] }, { message: { id: '9', channel_id: TEXT } });
const submit = (custom_id, values, extra = {}, opts) =>
  interact(5, {
    custom_id,
    resolved: extra,
    components: Object.entries(values).map(([id, v]) => ({
      type: 18,
      component: { custom_id: id, ...(Array.isArray(v) ? { values: v } : { value: v }) },
    })),
  }, opts);
const newAkte = (user, name) =>
  submit(
    'akte:new',
    { discord_id: [user], abteilung: ['15'], rang: 'POK', name, notiz: '' },
    { users: { [user]: members[user].user }, members: { [user]: { nick: members[user].nick } } },
  );

/* ----------------------------- Tests ------------------------------- */

const state = mkdtempSync(join(tmpdir(), 'bcpp-'));
let worker;

before(async () => {
  await new Promise((r) => discord.listen(0, '127.0.0.1', r));
  const wrangler = join(import.meta.dirname, '../node_modules/wrangler/bin/wrangler.js');
  const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };
  execFileSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state], { env });
  const vars = {
    DISCORD_API: `http://127.0.0.1:${discord.address().port}`,
    DISCORD_PUBLIC_KEY: publicHex,
    DISCORD_BOT_TOKEN: 'test-token',
  };
  const args = Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`]);
  worker = spawn(process.execPath, [wrangler, 'dev', '--port', PORT, '--persist-to', state, ...args], { env, stdio: 'inherit' });
  for (let i = 0; i < 120; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Worker ist nicht gestartet');
});

after(async () => {
  worker?.kill();
  discord.close();
  discord.closeAllConnections();
  if (worker) await new Promise((r) => worker.once('exit', r));
  rmSync(state, { recursive: true, force: true });
});

test('Signatur: PING wird beantwortet, gefälschte Anfragen abgelehnt', async () => {
  assert.deepEqual(await (await send({ type: 1 })).json(), { type: 1 });
  assert.equal((await send({ type: 1 }, { signature: '00'.repeat(64) })).status, 401);
  assert.equal((await send({ type: 1 }, { signature: 'kaputt' })).status, 401);
});

test('Einrichtung mit /aufbau und /panel', async () => {
  assert.match((await command('panel')).data.content, /noch nicht eingerichtet/);

  const form = await command('aufbau', { permissions: '32' });
  assert.equal(form.type, 9);
  assert.deepEqual(form.data.components[0].component.channel_types, [15]);

  const setup = [{ forum: [FORUM], rollen: [TEAM] }, { channels: { [FORUM]: { id: FORUM, type: 15 } } }];
  assert.match((await submit('aufbau:modal', ...setup)).data.content, /Server verwalten/);
  forumDeny = String(1n << 38n);
  const missing = await submit('aufbau:modal', ...setup, { permissions: '32' });
  assert.match(missing.data.embeds[0].fields[2].value, /`SendMessagesInThreads`/);
  forumDeny = '0';
  const saved = await submit('aufbau:modal', ...setup, { permissions: '32' });
  assert.equal(saved.data.embeds[0].fields.length, 2);

  const again = await command('aufbau', { permissions: '32' });
  assert.deepEqual(again.data.components[1].component.default_values, [{ id: TEAM, type: 'role' }]);

  assert.equal((await command('panel')).data.custom_id, 'panel:modal');
  assert.match((await submit('panel:modal', { kanal_id: TEXT })).data.content, /Panel wurde in/);
  assert.match((await submit('panel:modal', { kanal_id: '999999999999999999' })).data.content, /nicht gefunden/);
  assert.match((await submit('panel:modal', { kanal_id: FORUM })).data.content, /normalen Text-Kanal/);
});

test('Zugriff nur mit Rolle oder als Administrator', async () => {
  assert.match((await click('akte:view:1', { roles: [] })).data.content, /Kein Zugriff/);
  assert.match((await click('akte:view:1', { roles: [], permissions: '8' })).data.content, /existiert nicht mehr/);
});

test('Akte anlegen', async () => {
  assert.match((await choose('panel:select', 'eintrag:warn')).data.content, /noch keine Personalakten/);
  assert.equal((await choose('panel:select', 'akte_neu')).data.components.length, 5);

  failThreads = true;
  assert.match((await newAkte(NIKE, 'Max')).data.content, /fehlen Rechte im Akten-Forum/);
  failThreads = false;

  assert.match((await newAkte(NIKE, 'Max')).data.content, /angelegt/);
  assert.match((await newAkte(LENA, 'Lena M.')).data.content, /angelegt/);
  assert.match((await newAkte(NIKE, 'Doppelt')).data.content, /bereits eine Personalakte/);
  assert.deepEqual(Object.values(threads).map((t) => t.name), ['Nike', 'Lena K.']);
  assert.ok(calls.every((c) => c.auth === 'Bot test-token'));
});

const akteId = () => Object.values(threads)[0].message.components[0].components[0].custom_id.split(':')[2];

test('Einträge anlegen, ansehen, bearbeiten und löschen', async () => {
  const form = await choose('panel:select', 'eintrag:warn');
  assert.deepEqual(form.data.components[0].component.options.map((o) => o.label), ['Lena K.', 'Nike']);
  assert.equal(form.data.custom_id, 'entry:new:warn:a');

  for (let n = 1; n <= 11; n++) {
    const res = await submit('entry:new:warn:a', { akte: [akteId()], grund: `Grund ${n}`, details: '', dauer: '' });
    assert.match(res.data.content, new RegExp(`Eintrag #${n}\\)`));
  }
  await submit('entry:new:dienst:u', { beamter: [NIKE], aktivitaet: ['8'], zuverlaessigkeit: ['7'], verhalten: ['9'], bemerkung: '' });
  const overview = Object.values(threads)[0].message;
  assert.match(overview.embeds[0].fields[0].value, /Warn: \*\*11\*\*/);
  assert.match(overview.embeds[0].fields[1].value, /Aktivität: \*\*8\/10/);

  const list = await click(`akte:view:${akteId()}`);
  assert.equal(list.data.flags, 64);
  assert.match(list.data.embeds[0].footer.text, /Seite 1\/2 • 12 Einträge/);
  assert.match((await click(`view:p:${akteId()}:alle:1`)).data.embeds[0].description, /Grund 1\b/);
  assert.match((await choose(`view:f:${akteId()}`, 'dienst')).data.embeds[0].footer.text, /1 Einträge/);
  assert.match((await choose(`view:o:${akteId()}:alle:0`, '12')).data.embeds[0].fields[0].value, /▰{8}▱▱ \*\*8\/10/);

  const edit = await click('entry:edit:1');
  assert.equal(edit.data.components[0].component.value, 'Grund 1');
  const saved = await submit('entry:save:1', { grund: 'Neu', details: '', dauer: '' });
  assert.equal(saved.type, 6);
  assert.match(saved.data.content, /aktualisiert/);
  assert.equal((await submit('find:entry', { nummer: '#1' })).data.embeds[0].fields[0].value, 'Neu');

  assert.match((await click('entry:del:1')).data.content, /wirklich gelöscht/);
  assert.match((await click('entry:delok:1')).data.content, /wurde gelöscht/);
  assert.match((await submit('find:entry', { nummer: '1' })).data.content, /existiert nicht/);
});

test('Stammdaten ändern, suchen und Akte löschen', async () => {
  members[NIKE].nick = 'Nike Neu';
  const res = await submit(
    `akte:save:${akteId()}`,
    { discord_id: [NIKE], abteilung: ['25'], rang: 'PHK', name: 'Max', notiz: 'Test' },
    { users: { [NIKE]: members[NIKE].user }, members: { [NIKE]: { nick: 'Nike Neu' } } },
  );
  assert.match(res.data.content, /gespeichert/);
  assert.equal(Object.values(threads)[0].name, 'Nike Neu');
  assert.match(Object.values(threads)[0].message.embeds[0].description, /25 – SEK/);

  assert.match((await submit('find:search', { suche: 'nike' })).data.embeds[0].description, /PHK/);
  assert.match((await submit('find:search', { suche: 'niemand' })).data.content, /Keine Personalakte/);

  const id = akteId();
  assert.match((await click(`akte:del:${id}`)).data.content, /komplette Personalakte/);
  assert.match((await click(`akte:delok:${id}`)).data.content, /wurde gelöscht/);
  assert.equal(Object.keys(threads).length, 1);
  assert.match((await submit('find:entry', { nummer: '2' })).data.content, /existiert nicht/);
});

test('Veraltete Optionen geben eine verständliche Meldung', async () => {
  assert.match((await choose('panel:select', 'eintrag:problem')).data.content, /gibt es nicht mehr/);
  assert.match((await click('alt:knopf')).data.content, /gibt es nicht mehr/);
});
