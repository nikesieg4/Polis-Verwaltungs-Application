// Datenbank: Cloudflare D1, direkt an den Worker angebunden (Binding „DB“ in wrangler.toml).
import { env } from 'cloudflare:workers';

const now = () => Math.floor(Date.now() / 1000);
const prepare = (sql, params = []) => env.DB.prepare(sql).bind(...params.map((p) => p ?? null));

const all = async (sql, params) => (await prepare(sql, params).all()).results;
const get = (sql, params) => prepare(sql, params).first();
async function run(sql, params) {
  const { meta } = await prepare(sql, params).run();
  return { lastId: meta.last_row_id };
}

/* ------------------------------------------------------------------ */
/* Server-Konfiguration                                                */
/* ------------------------------------------------------------------ */

async function getConfig(guildId) {
  const row = await get('SELECT * FROM guild_config WHERE guild_id = ?', [guildId]);
  if (!row) return null;
  let roles = [];
  try {
    roles = JSON.parse(row.access_role_ids);
  } catch {
    /* beschädigter Wert → keine Rollen */
  }
  return { ...row, access_role_ids: Array.isArray(roles) ? roles : [] };
}

async function saveConfig(guildId, { forumChannelId, accessRoleIds }) {
  await run(
    `INSERT INTO guild_config (guild_id, forum_channel_id, access_role_ids, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (guild_id) DO UPDATE SET
       forum_channel_id = excluded.forum_channel_id,
       access_role_ids = excluded.access_role_ids,
       updated_at = excluded.updated_at`,
    [guildId, forumChannelId, JSON.stringify(accessRoleIds), now()],
  );
}

async function setPanel(guildId, channelId, messageId) {
  await run('UPDATE guild_config SET panel_channel_id = ?, panel_message_id = ?, updated_at = ? WHERE guild_id = ?', [
    channelId,
    messageId,
    now(),
    guildId,
  ]);
}

/* ------------------------------------------------------------------ */
/* Akten                                                               */
/* ------------------------------------------------------------------ */

async function createAkte(guildId, data, userId) {
  const r = await run(
    `INSERT INTO akten (guild_id, name, dienstnummer, rang, discord_id, discord_name, abteilung, notiz, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      guildId,
      data.name,
      data.dienstnummer,
      data.rang,
      data.discord_id,
      data.discord_name,
      data.abteilung,
      data.notiz,
      userId,
      now(),
    ],
  );
  return r.lastId;
}

const getAkte = (id) => get('SELECT * FROM akten WHERE id = ?', [id]);

async function setAkteThread(id, threadId) {
  await run('UPDATE akten SET thread_id = ? WHERE id = ?', [threadId, id]);
}

async function updateAkte(id, data, userId) {
  await run(
    `UPDATE akten SET name = ?, dienstnummer = ?, rang = ?, discord_id = ?, discord_name = ?, abteilung = ?, notiz = ?,
       updated_by = ?, updated_at = ?
     WHERE id = ?`,
    [
      data.name,
      data.dienstnummer,
      data.rang,
      data.discord_id,
      data.discord_name,
      data.abteilung,
      data.notiz,
      userId,
      now(),
      id,
    ],
  );
}

async function deleteAkte(id) {
  await env.DB.batch([
    prepare('DELETE FROM eintraege WHERE akte_id = ?', [id]),
    prepare('DELETE FROM akten WHERE id = ?', [id]),
  ]);
}

async function findAkteByDienstnummer(guildId, abteilung, dn) {
  return get(
    `SELECT * FROM akten WHERE guild_id = ? AND coalesce(abteilung, '') = ? AND lower(dienstnummer) = lower(?)`,
    [guildId, abteilung ?? '', dn],
  );
}

async function findAkteByDiscord(guildId, discordId) {
  return get('SELECT * FROM akten WHERE guild_id = ? AND discord_id = ?', [guildId, discordId]);
}

async function searchAkten(guildId, query, limit = 10) {
  const q = query.trim().replace(/^\[|\]$/g, '');
  // Format "15|04" → Abteilung + Dienstnummer
  const abtDn = q.match(/^(\d+)\s*[|/]\s*(.+)$/);
  if (abtDn) {
    return all(
      `SELECT * FROM akten WHERE guild_id = ? AND abteilung = ? AND lower(dienstnummer) LIKE ? ORDER BY dienstnummer LIMIT ?`,
      [guildId, abtDn[1], `%${abtDn[2].toLowerCase().replace(/[%_]/g, '')}%`, limit],
    );
  }
  const like = `%${q.toLowerCase().replace(/[%_]/g, '')}%`;
  return all(
    `SELECT * FROM akten WHERE guild_id = ? AND (lower(name) LIKE ? OR lower(coalesce(dienstnummer, '')) LIKE ?
       OR lower(coalesce(discord_name, '')) LIKE ?)
     ORDER BY abteilung, dienstnummer, name LIMIT ?`,
    [guildId, like, like, like, limit],
  );
}

async function setDiscordName(id, name) {
  await run('UPDATE akten SET discord_name = ? WHERE id = ?', [name, id]);
}

/* ------------------------------------------------------------------ */
/* Einträge                                                            */
/* ------------------------------------------------------------------ */

function parseDaten(raw) {
  try {
    return JSON.parse(raw || '{}') ?? {};
  } catch {
    return {}; // beschädigter Eintrag soll nicht die ganze Akte unbrauchbar machen
  }
}
const parseEntry = (row) => (row ? { ...row, daten: parseDaten(row.daten) } : null);

async function createEntry(akte, typ, daten, userId) {
  const r = await run(
    `INSERT INTO eintraege (akte_id, guild_id, typ, daten, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [akte.id, akte.guild_id, typ, JSON.stringify(daten), userId, now()],
  );
  return r.lastId;
}

async function getEntry(id) {
  return parseEntry(await get('SELECT * FROM eintraege WHERE id = ?', [id]));
}

async function updateEntry(id, daten, userId) {
  await run('UPDATE eintraege SET daten = ?, updated_by = ?, updated_at = ? WHERE id = ?', [
    JSON.stringify(daten),
    userId,
    now(),
    id,
  ]);
}

async function deleteEntry(id) {
  await run('DELETE FROM eintraege WHERE id = ?', [id]);
}

async function listEntries(akteId) {
  return (await all('SELECT * FROM eintraege WHERE akte_id = ? ORDER BY created_at ASC, id ASC', [akteId])).map(
    parseEntry,
  );
}

const listAkten = (guildId) =>
  all(`SELECT * FROM akten WHERE guild_id = ? ORDER BY lower(coalesce(discord_name, name))`, [guildId]);

export {
  listAkten,
  getConfig,
  saveConfig,
  setPanel,
  createAkte,
  getAkte,
  setAkteThread,
  updateAkte,
  deleteAkte,
  findAkteByDienstnummer,
  findAkteByDiscord,
  searchAkten,
  setDiscordName,
  createEntry,
  getEntry,
  updateEntry,
  deleteEntry,
  listEntries,
};
