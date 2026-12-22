// Einmaliger Umzug: kopiert die Akten aus der Datenbank-Datei des alten Server-Bots nach Cloudflare D1.
// Läuft auf dem alten Server und liest dort die Zugangsdaten aus der .env. Die alte Datei wird nicht verändert.
//   node umzug.mjs [ordner]     (Standard: /opt/bcpp-bot)
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATABASE_ID = '7ca53ad3-2f74-4dda-a75a-7be33981e517'; // „bcpp“, wie in wrangler.toml
const COLUMNS = {
  guild_config: ['guild_id', 'forum_channel_id', 'access_role_ids', 'panel_channel_id', 'panel_message_id', 'updated_at'],
  akten: [
    'id', 'guild_id', 'name', 'dienstnummer', 'rang', 'discord_id', 'notiz', 'thread_id',
    'created_by', 'created_at', 'updated_by', 'updated_at', 'abteilung', 'discord_name',
  ],
  eintraege: ['id', 'akte_id', 'guild_id', 'typ', 'daten', 'message_id', 'created_by', 'created_at', 'updated_by', 'updated_at'],
};

const dir = process.argv[2] ?? '/opt/bcpp-bot';
const stop = (message, code = 1) => {
  console.log(message);
  process.exit(code);
};

if (existsSync(`${dir}/.env`)) process.loadEnvFile(`${dir}/.env`);
const env = (key) => (process.env[key] ?? '').trim().replace(/^["']|["']$/g, '');

const path = resolve(dir, env('SQLITE_PATH') || './data/bcpp.db');
if (!existsSync(path)) stop(`ℹ️ Keine lokale Datenbank gefunden (${path}). Es gibt nichts zu kopieren.`, 0);
const local = new DatabaseSync(path);
const hasTable = (t) => local.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t);
const rows = Object.fromEntries(
  Object.keys(COLUMNS).map((t) => [t, hasTable(t) ? local.prepare(`SELECT * FROM ${t}`).all() : []]),
);
const summary = `${rows.akten.length} Akten, ${rows.eintraege.length} Einträge, ${rows.guild_config.length} Server-Einstellungen`;
console.log(`📂 Auf dem Server gefunden: ${summary}`);
if (!Object.values(rows).some((r) => r.length)) stop('ℹ️ Die lokale Datenbank ist leer. Es gibt nichts zu kopieren.', 0);

const [accountId, apiToken] = [env('CF_ACCOUNT_ID'), env('CF_API_TOKEN')];
if (!accountId || !apiToken) {
  stop(`❌ In ${dir}/.env fehlen CF_ACCOUNT_ID oder CF_API_TOKEN (Berechtigung „D1 Edit“). Es wurde nichts kopiert.`);
}
const api = process.env.CF_API ?? 'https://api.cloudflare.com/client/v4';

async function d1(sql, params = []) {
  const res = await fetch(`${api}/accounts/${accountId}/d1/database/${DATABASE_ID}/query`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sql, params }),
  });
  const json = await res.json().catch(() => ({}));
  if (!json.success) stop(`❌ Cloudflare: ${json.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`}\nBitte den Befehl noch einmal ausführen.`);
  return json.result[0].results;
}

// IDs müssen gleich bleiben, denn die Buttons in den Forum-Posts verweisen darauf.
// Deshalb abbrechen, wenn in D1 unter derselben ID schon etwas anderes steht.
for (const table of ['akten', 'eintraege']) {
  const mine = new Map(rows[table].map((r) => [r.id, r.created_at]));
  for (const r of await d1(`SELECT id, created_at FROM ${table}`)) {
    if (mine.has(r.id) && mine.get(r.id) !== r.created_at) {
      stop(`❌ In Cloudflare gibt es unter ${table} #${r.id} schon etwas anderes. Es wurde nichts kopiert, bitte melde dich bei Claude.`);
    }
  }
}

for (const [table, columns] of Object.entries(COLUMNS)) {
  const sql = `INSERT OR IGNORE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  for (const r of rows[table]) await d1(sql, columns.map((c) => r[c] ?? null));
}
console.log(`✅ Nach Cloudflare kopiert: ${summary}`);
