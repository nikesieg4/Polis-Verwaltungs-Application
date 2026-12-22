// Panel, Personalakten und Einträge.
import * as db from '../db.js';
import { requireAccess } from '../access.js';
import { ABTEILUNGEN, abteilungName, AKTE_FIELDS, summary, TYPES } from '../categories.js';
import { BRAND_COLOR } from '../config.js';
import {
  button,
  ButtonStyle,
  ChannelType,
  deferred,
  memberName,
  modalValues,
  reply,
  rest,
  restOrNull,
  row,
  showModal,
  update,
  userId,
  UserError,
} from '../discord.js';
import {
  akteMessage,
  BEAMTER_FIELD,
  buildModal,
  cut,
  entriesView,
  entryDetailView,
  panelMessage,
  readModal,
  threadName,
} from '../ui.js';

/* ------------------------------------------------------------------ */
/* Hilfsfunktionen                                                     */
/* ------------------------------------------------------------------ */

const MAX_SELECT_OPTIONS = 25; // Discord-Limit für Auswahlmenüs
const REQUIRE_TAG = 1 << 4; // Forum-Einstellung „Tag erforderlich“
const threadLink = (akte) => (akte.thread_id ? `<#${akte.thread_id}>` : `**${akte.name}**`);

/**
 * Feld „Beamter“ für Formulare: Auswahl nur aus Beamten MIT Personalakte.
 * Bis 25 Akten als Liste (mode 'a'), darüber Mitgliedersuche + Prüfung beim Absenden (mode 'u').
 */
async function beamterField(guildId) {
  const list = await db.listAkten(guildId);
  if (!list.length) {
    throw new UserError('Es gibt noch keine Personalakten. Lege zuerst eine über **👮 Personalakte anlegen** an.');
  }
  if (list.length > MAX_SELECT_OPTIONS) return { mode: 'u', field: BEAMTER_FIELD };
  return {
    mode: 'a',
    field: {
      id: 'akte',
      label: 'Beamter',
      description: 'Nur Beamte mit Personalakte',
      type: 'select',
      required: true,
      options: list.map((a) => ({
        value: String(a.id),
        label: a.discord_name || a.name,
        description: [a.abteilung ? `${a.abteilung} ${abteilungName(a.abteilung)}` : '', a.rang, a.name]
          .filter(Boolean)
          .join(' · '),
      })),
    },
  };
}

/** Liest die ausgewählte Akte aus einem Formular mit beamterField() */
async function akteFromModal(interaction, mode) {
  const values = modalValues(interaction);
  const id = values[mode === 'a' ? 'akte' : BEAMTER_FIELD.id]?.[0];
  if (!id) throw new UserError('Bitte einen Beamten auswählen.');
  if (mode === 'a') return loadAkte(interaction.guild_id, id);

  const akte = await db.findAkteByDiscord(interaction.guild_id, id);
  if (!akte) {
    throw new UserError(
      `Für <@${id}> gibt es noch keine Personalakte. Lege sie zuerst über **👮 Personalakte anlegen** an ` +
        '(bei älteren Akten: Discord-Mitglied über **Stammdaten bearbeiten** in der Akte zuordnen).',
    );
  }
  return akte;
}

async function loadAkte(guildId, id) {
  const akte = await db.getAkte(Number(id));
  if (akte?.guild_id !== guildId) throw new UserError('Diese Personalakte existiert nicht mehr.');
  return akte;
}

async function loadEntry(guildId, id) {
  const entry = await db.getEntry(Number(id));
  if (entry?.guild_id !== guildId) throw new UserError(`Eintrag #${id} existiert nicht.`);
  if (!TYPES[entry.typ]) throw new UserError(`Eintrag #${id} hat eine Art, die es nicht mehr gibt.`);
  return entry;
}

async function getThread(akte) {
  const thread = akte.thread_id && (await restOrNull('GET', `/channels/${akte.thread_id}`));
  if (!thread) {
    throw new UserError(
      `Der Forum-Post der Akte **${akte.name}** wurde nicht gefunden (gelöscht?). Die Daten sind aber noch gespeichert.`,
    );
  }
  return thread;
}

/** Aktualisiert die Übersicht (erste Nachricht) und den Titel des Forum-Posts. */
async function refreshAkte(akteId) {
  const akte = await db.getAkte(akteId);
  const [thread, entries, member] = await Promise.all([
    getThread(akte),
    db.listEntries(akte.id),
    akte.discord_id ? restOrNull('GET', `/guilds/${akte.guild_id}/members/${akte.discord_id}`) : null,
  ]);
  if (thread.thread_metadata?.archived) await rest('PATCH', `/channels/${thread.id}`, { archived: false });

  // Discord-Namen aktuell halten (Name des Forum-Beitrags)
  if (member && memberName(member) !== akte.discord_name) {
    akte.discord_name = memberName(member);
    await db.setDiscordName(akte.id, akte.discord_name);
  }
  // Die erste Nachricht eines Forum-Posts hat dieselbe ID wie der Post
  await rest('PATCH', `/channels/${thread.id}/messages/${thread.id}`, akteMessage(akte, entries));
  // Discord erlaubt nur 2 Umbenennungen pro 10 Minuten → sonst klappt es beim nächsten Eintrag
  const name = threadName(akte);
  if (thread.name !== name) {
    await rest('PATCH', `/channels/${thread.id}`, { name }).catch((err) => console.warn('[Titel]', err.message));
  }
}

/**
 * Übersicht aktualisieren, nachdem die Daten schon gespeichert sind.
 * Ein Fehler hier darf die Aktion nicht als „fehlgeschlagen“ melden (sonst wird sie doppelt ausgeführt).
 */
async function safeRefresh(akteId) {
  try {
    await refreshAkte(akteId);
    return '';
  } catch (err) {
    console.error(`[Übersicht] Akte #${akteId}:`, err.message);
    return '\n-# ⚠️ Gespeichert, aber die Übersicht im Forum-Post konnte gerade nicht aktualisiert werden. Das passiert beim nächsten Eintrag automatisch.';
  }
}

/** Formularwerte der Stammdaten prüfen + aktuellen Discord-Namen des Beamten ermitteln */
async function parseAkteInput(interaction, current = null) {
  const data = readModal(interaction, AKTE_FIELDS);
  if (!data.discord_id) throw new UserError('Bitte den Beamten (Discord) auswählen.');
  if (!ABTEILUNGEN.some((a) => a.id === data.abteilung)) throw new UserError('Bitte eine Abteilung auswählen.');

  const { users, members } = interaction.data.resolved ?? {};
  const user = users?.[data.discord_id];
  const member = members?.[data.discord_id];
  if (!user || !member) throw new UserError('Dieses Mitglied ist nicht (mehr) auf dem Server.');
  if (user.bot) throw new UserError('Für Bots kann keine Personalakte angelegt werden.');
  data.discord_name = memberName(member, user);

  const sameUser = await db.findAkteByDiscord(interaction.guild_id, data.discord_id);
  if (sameUser && sameUser.id !== current?.id) {
    throw new UserError(`<@${data.discord_id}> hat bereits eine Personalakte: ${threadLink(sameUser)}`);
  }
  // Dienstnummer ist nicht mehr im Formular – vorhandene Werte älterer Akten bleiben erhalten
  data.dienstnummer = current?.dienstnummer ?? null;
  const sameDn =
    data.dienstnummer && (await db.findAkteByDienstnummer(interaction.guild_id, data.abteilung, data.dienstnummer));
  if (sameDn && sameDn.id !== current.id) {
    throw new UserError(
      `Die Dienstnummer **[${data.abteilung}|${data.dienstnummer}]** gehört bereits zur Akte von **${sameDn.name}**.`,
    );
  }
  return data;
}

function readEntry(interaction, typ) {
  const values = readModal(interaction, TYPES[typ].fields);
  for (const f of TYPES[typ].fields) {
    if (f.required && !values[f.id]) throw new UserError(`Das Feld **${f.name}** muss ausgefüllt werden.`);
  }
  return values;
}

/* ------------------------------------------------------------------ */
/* Panel-Auswahl                                                       */
/* ------------------------------------------------------------------ */

export async function panelSelect(interaction, ctx) {
  // Auswahl im Menü zurücksetzen, damit dieselbe Option erneut gewählt werden kann
  const { channel_id: channelId, id } = interaction.message;
  ctx.waitUntil(
    rest('PATCH', `/channels/${channelId}/messages/${id}`, panelMessage()).catch((err) => console.warn('[Panel]', err.message)),
  );
  await requireAccess(interaction);

  const [action, typ] = interaction.data.values[0].split(':');
  switch (action) {
    case 'akte_neu':
      return showModal(buildModal('akte:new', '👮 Neue Personalakte', AKTE_FIELDS));
    case 'eintrag': {
      const t = TYPES[typ];
      if (!t) break;
      const { mode, field } = await beamterField(interaction.guild_id);
      return showModal(buildModal(`entry:new:${typ}:${mode}`, `${t.emoji} ${t.label}`, [field, ...t.fields]));
    }
    case 'bearbeiten':
      return showModal(
        buildModal('find:entry', '📝 Eintrag bearbeiten', [
          {
            id: 'nummer',
            label: 'Eintrags-Nummer',
            description: 'Steht im Eintrag oben, z. B. „Eintrag #12“',
            type: 'short',
            required: true,
            max: 12,
            placeholder: '12',
          },
        ]),
      );
    case 'akte_bearbeiten': {
      const { mode, field } = await beamterField(interaction.guild_id);
      return showModal(buildModal(`find:akte:${mode}`, '🗂️ Stammdaten bearbeiten', [field]));
    }
    case 'suchen':
      return showModal(
        buildModal('find:search', '🔎 Akte suchen', [
          {
            id: 'suche',
            label: 'Suche',
            description: 'Ingame-Name, Discord-Name, Dienstnummer oder z. B. 15|04',
            type: 'short',
            required: true,
            max: 80,
          },
        ]),
      );
  }
  // veraltetes Panel → wird oben neu angezeigt
  throw new UserError('Diese Option gibt es nicht mehr. Das Panel wurde aktualisiert, bitte erneut auswählen.');
}

/* ------------------------------------------------------------------ */
/* Personalakten                                                       */
/* ------------------------------------------------------------------ */

export async function akteNew(interaction, ctx) {
  const cfg = await requireAccess(interaction);
  return deferred(ctx, interaction, async () => {
    const data = await parseAkteInput(interaction);
    const forum = await restOrNull('GET', `/channels/${cfg.forum_channel_id}`);
    if (forum?.type !== ChannelType.FORUM) {
      throw new UserError('Das Akten-Forum existiert nicht mehr oder der Bot darf es nicht sehen. Bitte **/aufbau** erneut ausführen.');
    }

    const id = await db.createAkte(interaction.guild_id, data, userId(interaction));
    const akte = await db.getAkte(id);
    const tag = forum.flags & REQUIRE_TAG ? forum.available_tags?.[0]?.id : null;
    let thread;
    try {
      thread = await rest(
        'POST',
        `/channels/${forum.id}/threads`,
        { name: threadName(akte), message: akteMessage(akte, []), applied_tags: tag ? [tag] : [] },
        `Personalakte angelegt von ${interaction.member.user.username}`,
      );
    } catch (err) {
      await db.deleteAkte(id);
      if (err.code === 50013 || err.code === 50001) {
        throw new UserError('Dem Bot fehlen Rechte im Akten-Forum (Beiträge erstellen, Nachrichten senden, Threads verwalten).');
      }
      throw err;
    }
    await db.setAkteThread(id, thread.id);
    return `✅ Personalakte für <@${akte.discord_id}> angelegt: <#${thread.id}>`;
  });
}

export async function akteEditButton(interaction, ctx, id) {
  await requireAccess(interaction);
  const akte = await loadAkte(interaction.guild_id, id);
  return showModal(buildModal(`akte:save:${akte.id}`, '🗂️ Stammdaten bearbeiten', AKTE_FIELDS, akte));
}

export async function akteSave(interaction, ctx, id) {
  await requireAccess(interaction);
  return deferred(ctx, interaction, async () => {
    const akte = await loadAkte(interaction.guild_id, id);
    const data = await parseAkteInput(interaction, akte);
    await db.updateAkte(akte.id, data, userId(interaction));
    const warn = await safeRefresh(akte.id);
    return `✅ Stammdaten von **${data.name}** gespeichert${akte.thread_id ? `: <#${akte.thread_id}>` : '.'}${warn}`;
  });
}

export async function akteDeleteButton(interaction, ctx, id) {
  await requireAccess(interaction);
  const akte = await loadAkte(interaction.guild_id, id);
  return reply({
    content: `⚠️ Soll die **komplette Personalakte von ${akte.name}** inkl. aller Einträge und des Forum-Posts wirklich gelöscht werden? Das kann nicht rückgängig gemacht werden.`,
    components: [
      row(
        button(`akte:delok:${akte.id}`, ButtonStyle.DANGER, 'Akte endgültig löschen', '🗑️'),
        button('cancel', ButtonStyle.SECONDARY, 'Abbrechen'),
      ),
    ],
  });
}

export async function akteDeleteConfirm(interaction, ctx, id) {
  await requireAccess(interaction);
  const work = async () => {
    const akte = await loadAkte(interaction.guild_id, id);
    await db.deleteAkte(akte.id);
    let note = '';
    if (akte.thread_id) {
      const reason = `Personalakte gelöscht von ${interaction.member.user.username}`;
      await rest('DELETE', `/channels/${akte.thread_id}`, undefined, reason).catch((err) => {
        if (err.status !== 404) note = `\n-# ⚠️ Der Forum-Post <#${akte.thread_id}> konnte nicht gelöscht werden. Bitte von Hand löschen.`;
      });
    }
    return { content: `🗑️ Personalakte von **${akte.name}** wurde gelöscht.${note}`, components: [] };
  };
  return deferred(ctx, interaction, work, { inPlace: true });
}

export async function findAkte(interaction, ctx, mode) {
  await requireAccess(interaction);
  const akte = await akteFromModal(interaction, mode);
  return reply({
    content: `🗂️ Personalakte von **${akte.name}** – ${threadLink(akte)}`,
    components: [row(button(`akte:edit:${akte.id}`, ButtonStyle.PRIMARY, 'Stammdaten bearbeiten', '🗂️'))],
  });
}

export async function search(interaction) {
  await requireAccess(interaction);
  const q = modalValues(interaction).suche.trim();
  const rows = await db.searchAkten(interaction.guild_id, q, 15);
  if (!rows.length) throw new UserError(`Keine Personalakte für „${cut(q, 50)}“ gefunden.`);
  const lines = rows.map((a) => `• ${threadLink(a)} · ${a.discord_id ? `<@${a.discord_id}>` : ''} · ${a.rang || '—'}`);
  return reply({
    embeds: [{ color: BRAND_COLOR, title: `🔎 Suchergebnisse für „${cut(q, 50)}“`, description: lines.join('\n') }],
  });
}

/* ------------------------------------------------------------------ */
/* Einträge                                                            */
/* ------------------------------------------------------------------ */

export async function entryNew(interaction, ctx, typ, mode) {
  const t = TYPES[typ];
  if (!t) throw new UserError('Unbekannte Eintragsart.');
  await requireAccess(interaction);
  const values = readEntry(interaction, typ);

  return deferred(ctx, interaction, async () => {
    const akte = await akteFromModal(interaction, mode); // nur Beamte mit Personalakte
    await getThread(akte);
    const entryId = await db.createEntry(akte, typ, values, userId(interaction));
    const warn = await safeRefresh(akte.id);
    return (
      `✅ ${t.emoji} **${t.label}** (Eintrag #${entryId}) zur Akte von **${akte.name}** hinzugefügt: <#${akte.thread_id}>\n` +
      `-# Ansehen über den Button „📋 Einträge anzeigen“ in der Akte.${warn}`
    );
  });
}

export async function findEntry(interaction) {
  await requireAccess(interaction);
  const nr = modalValues(interaction).nummer.replace(/\D/g, '');
  if (!nr) throw new UserError('Bitte eine Eintrags-Nummer angeben.');
  const entry = await loadEntry(interaction.guild_id, nr);
  return reply(entryDetailView(entry, await loadAkte(interaction.guild_id, entry.akte_id)));
}

export async function entryEditButton(interaction, ctx, id) {
  await requireAccess(interaction);
  const entry = await loadEntry(interaction.guild_id, id);
  const t = TYPES[entry.typ];
  return showModal(buildModal(`entry:save:${entry.id}`, `📝 ${t.label} #${entry.id} bearbeiten`, t.fields, entry.daten));
}

export async function entrySave(interaction, ctx, id) {
  await requireAccess(interaction);
  const work = async () => {
    const entry = await loadEntry(interaction.guild_id, id);
    const akte = await loadAkte(interaction.guild_id, entry.akte_id);
    await db.updateEntry(entry.id, readEntry(interaction, entry.typ), userId(interaction));
    const warn = await safeRefresh(akte.id);
    const view = entryDetailView(await db.getEntry(entry.id), akte);
    return { ...view, content: `✅ Eintrag #${entry.id} wurde aktualisiert.${warn}` };
  };
  return deferred(ctx, interaction, work, { inPlace: true });
}

export async function entryDeleteButton(interaction, ctx, id) {
  await requireAccess(interaction);
  const entry = await loadEntry(interaction.guild_id, id);
  const t = TYPES[entry.typ];
  return update({
    content: `Soll **${t.emoji} ${t.label} #${entry.id}** („${cut(summary(entry), 80)}“) wirklich gelöscht werden?`,
    components: [
      row(
        button(`entry:delok:${entry.id}`, ButtonStyle.DANGER, 'Endgültig löschen', '🗑️'),
        button(`view:o:${entry.akte_id}:alle:0:${entry.id}`, ButtonStyle.SECONDARY, 'Abbrechen'),
      ),
    ],
  });
}

export async function entryDeleteConfirm(interaction, ctx, id) {
  await requireAccess(interaction);
  const work = async () => {
    const entry = await loadEntry(interaction.guild_id, id);
    const akte = await loadAkte(interaction.guild_id, entry.akte_id);
    await db.deleteEntry(entry.id);
    const warn = await safeRefresh(akte.id);
    return { ...entriesView(akte, await db.listEntries(akte.id)), content: `🗑️ Eintrag #${entry.id} wurde gelöscht.${warn}` };
  };
  return deferred(ctx, interaction, work, { inPlace: true });
}

/* ------------------------------------------------------------------ */
/* Einträge-Ansicht                                                    */
/* ------------------------------------------------------------------ */

async function loadView(interaction, akteId) {
  await requireAccess(interaction);
  const akte = await loadAkte(interaction.guild_id, akteId);
  return { akte, entries: await db.listEntries(akte.id) };
}

/** Button „📋 Einträge anzeigen“ in der Akte */
export async function akteViewButton(interaction, ctx, akteId) {
  const { akte, entries } = await loadView(interaction, akteId);
  return reply(entriesView(akte, entries));
}

export async function viewFilter(interaction, ctx, akteId) {
  const { akte, entries } = await loadView(interaction, akteId);
  return update(entriesView(akte, entries, interaction.data.values[0]));
}

export async function viewPage(interaction, ctx, akteId, typ, page) {
  const { akte, entries } = await loadView(interaction, akteId);
  return update(entriesView(akte, entries, typ, page));
}

export async function viewOpen(interaction, ctx, akteId, typ, page, entryId = interaction.data.values?.[0]) {
  const { akte, entries } = await loadView(interaction, akteId);
  const entry = entries.find((e) => String(e.id) === entryId);
  if (!entry || !TYPES[entry.typ]) {
    return update({ ...entriesView(akte, entries, typ, page), content: '❌ Dieser Eintrag existiert nicht mehr.' });
  }
  return update(entryDetailView(entry, akte, typ, page));
}

export const cancel = async () => update({ content: 'Abgebrochen.', embeds: [], components: [] });
