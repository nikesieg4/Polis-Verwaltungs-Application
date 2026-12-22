// Alles, was in Discord zu sehen ist: Panel, Formulare, Akten-Übersicht und Einträge-Ansicht.
import { BRAND_COLOR, ORG_NAME } from './config.js';
import { TYPES, summary, abteilungName } from './categories.js';
import { button, ButtonStyle, modalValues, row, select } from './discord.js';

export const cut = (s, n) => {
  s = String(s ?? '');
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const ts = (sec, style = 'f') => `<t:${sec}:${style}>`;

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

const PANEL_OPTIONS = [
  { value: 'akte_neu', label: 'Personalakte anlegen', emoji: '👮', description: 'Neue Akte für einen Beamten erstellen' },
  ...['warn', 'bann', 'meldung', 'positiv', 'negativ', 'merkmal', 'dienst', 'ausbildung'].map((k) => ({
    value: `eintrag:${k}`,
    label: TYPES[k].label,
    emoji: TYPES[k].emoji,
    description: TYPES[k].description,
  })),
  { value: 'bearbeiten', label: 'Eintrag bearbeiten / löschen', emoji: '📝', description: 'Vorhandenen Eintrag über seine Nummer ändern' },
  { value: 'akte_bearbeiten', label: 'Stammdaten bearbeiten', emoji: '🗂️', description: 'Abteilung, Rang, Beschreibung usw. ändern' },
  { value: 'suchen', label: 'Akte suchen', emoji: '🔎', description: 'Personalakte finden und öffnen' },
];

export function panelMessage() {
  const embed = {
    color: BRAND_COLOR,
    title: `🚔 ${ORG_NAME} – Aktenverwaltung`,
    description: [
      'Wähle unten im Menü aus, was du tun möchtest.',
      '',
      '👮 **Personalakte** – eigene Akte für jeden Beamten',
      '⚠️ **Warn** · 🔨 **Bann** · 📢 **Meldung / Info**',
      '✅ **Positive** und ❌ **Negative Einträge**',
      '🔍 **Wichtige Merkmale**',
      '🕒 **Dienstverhalten** · 🎓 **Ausbildungen**',
      '📝 **Bearbeitung** – Einträge jederzeit aktualisieren',
    ].join('\n'),
    footer: { text: '🔒 Zugriff ausschließlich für das Highteam der Polizei' },
  };
  return { embeds: [embed], components: [row(select('panel:select', '📂 Aktion auswählen …', PANEL_OPTIONS))] };
}

/* ------------------------------------------------------------------ */
/* Formulare                                                           */
/* ------------------------------------------------------------------ */

function modalComponent(f, value) {
  const required = Boolean(f.required);
  const base = { custom_id: f.id, required };
  const choice = { ...base, min_values: required ? 1 : 0, max_values: f.maxValues ?? 1 };
  const defaults = (type) => (value?.length ? { default_values: [value].flat().map((id) => ({ id, type })) } : {});

  switch (f.type) {
    case 'select':
      return {
        type: 3,
        ...choice,
        placeholder: 'Auswählen …',
        options: f.options
          .map((o) => (typeof o === 'string' ? { value: o, label: o } : o))
          .map((o) => ({
            value: o.value,
            label: cut(o.label, 100),
            default: String(value ?? '') === o.value,
            ...(o.description ? { description: cut(o.description, 100) } : {}),
          })),
      };
    case 'user': // Dropdown mit den Mitgliedern des Servers (Discord-eigene Suche)
      return { type: 5, ...choice, placeholder: 'Mitglied auswählen …', ...defaults('user') };
    case 'role':
      return { type: 6, ...choice, placeholder: 'Rollen auswählen …', ...defaults('role') };
    case 'forum':
      return { type: 8, ...choice, placeholder: 'Forum auswählen …', channel_types: [15], ...defaults('channel') };
    default: {
      const max_length = f.max ?? 4000;
      return {
        type: 4,
        ...base,
        style: f.type === 'paragraph' ? 2 : 1,
        max_length,
        ...(f.placeholder ? { placeholder: cut(f.placeholder, 100) } : {}),
        ...(value ? { value: cut(value, max_length) } : {}),
      };
    }
  }
}

/**
 * Baut ein Formular aus Felddefinitionen (höchstens 5).
 * fields: [{ id, label, description, type: short|paragraph|select|user|role|forum, required, max, maxValues, options, placeholder }]
 */
export function buildModal(custom_id, title, fields, values = {}) {
  return {
    custom_id,
    title: cut(title, 45),
    components: fields.map((f) => ({
      type: 18,
      label: cut(f.label, 45),
      ...(f.description ? { description: cut(f.description, 100) } : {}),
      component: modalComponent(f, values[f.id]),
    })),
  };
}

/** Liest die Werte eines mit buildModal gebauten Formulars aus (Auswahlmenüs: der erste gewählte Wert). */
export function readModal(interaction, fields) {
  const values = modalValues(interaction);
  return Object.fromEntries(
    fields.map((f) => {
      const v = values[f.id];
      return [f.id, (Array.isArray(v) ? (v[0] ?? '') : (v ?? '')).trim()];
    }),
  );
}

export const BEAMTER_FIELD = {
  id: 'beamter',
  label: 'Beamter',
  description: 'Beamten auf dem Server auswählen',
  type: 'user',
  required: true,
};

/* ------------------------------------------------------------------ */
/* Personalakte (Übersicht = erste Nachricht im Forum-Post)            */
/* ------------------------------------------------------------------ */

/** Name des Forum-Beitrags = Discord-Name des Beamten (ältere Akten ohne Discord: Ingame-Name) */
export function threadName(akte) {
  return cut(akte.discord_name || akte.name, 100);
}

function listField(items, max = 1024) {
  if (!items.length) return '—';
  const lines = [];
  let len = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const line = items[i];
    if (len + line.length + 1 > max - 20) {
      lines.unshift(`… und ${i + 1} weitere`);
      break;
    }
    lines.unshift(line);
    len += line.length + 1;
  }
  return lines.join('\n');
}

export function akteMessage(akte, entries) {
  const by = (typ) => entries.filter((e) => e.typ === typ);

  let color = BRAND_COLOR;
  if (by('bann').length) color = TYPES.bann.color;
  else if (by('warn').length) color = TYPES.warn.color;

  const description = [
    `**Discord:** ${akte.discord_id ? `<@${akte.discord_id}>` : '—'}`,
    `**Abteilung:** ${akte.abteilung ? `${akte.abteilung} – ${abteilungName(akte.abteilung)}` : '—'}`,
    akte.dienstnummer ? `**Dienstnummer:** ${akte.dienstnummer}` : '',
    `**Rang:** ${akte.rang || '—'}`,
    `**Ingame-Name:** ${akte.name}`,
    `**Angelegt:** ${ts(akte.created_at, 'D')}${akte.created_by ? ` von <@${akte.created_by}>` : ''}`,
    akte.notiz ? `\n📝 **Beschreibung:**\n${akte.notiz}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const stats = Object.entries(TYPES)
    .filter(([k]) => k !== 'dienst') // Dienstverhalten steht separat (nur das letzte)
    .map(([k, t]) => `${t.emoji} ${t.label}: **${by(k).length}**`)
    .join('\n');

  const dienst = by('dienst').at(-1);
  const dienstText = dienst
    ? `Aktivität: **${dienst.daten.aktivitaet}/10**\nZuverlässigkeit: **${dienst.daten.zuverlaessigkeit}/10**\n` +
      `Verhalten: **${dienst.daten.verhalten}/10**\n${ts(dienst.created_at, 'd')} · #${dienst.id}`
    : '—';

  const embed = {
    color,
    title: cut(`👮 Personalakte – ${akte.name}`, 256),
    description: cut(description, 4096),
    fields: [
      { name: '📊 Übersicht', value: stats, inline: true },
      { name: '🕒 Dienstverhalten (zuletzt)', value: dienstText, inline: true },
      {
        name: '🎓 Ausbildungen',
        value: listField(by('ausbildung').map((e) => `• ${cut(e.daten.ausbildung, 60)} – ${e.daten.ergebnis} (#${e.id})`)),
      },
      {
        name: '🔍 Wichtige Merkmale',
        value: listField(by('merkmal').map((e) => `• **${e.daten.art}:** ${cut(e.daten.merkmal, 70)} (#${e.id})`)),
      },
      {
        name: '📜 Letzte Einträge',
        value: listField(
          entries
            .slice(-8)
            .map((e) => `\`#${e.id}\` ${TYPES[e.typ]?.emoji ?? ''} ${cut(summary(e), 60)} · ${ts(e.created_at, 'd')}`),
        ),
      },
    ],
    footer: { text: `Akte #${akte.id} • zuletzt aktualisiert` },
    timestamp: new Date().toISOString(),
  };

  const buttons = row(
    button(`akte:view:${akte.id}`, ButtonStyle.PRIMARY, `Einträge anzeigen (${entries.length})`, '📋'),
    button(`akte:edit:${akte.id}`, ButtonStyle.SECONDARY, 'Stammdaten bearbeiten', '🗂️'),
    button(`akte:del:${akte.id}`, ButtonStyle.DANGER, 'Akte löschen', '🗑️'),
  );
  return { embeds: [embed], components: [buttons] };
}

/* ------------------------------------------------------------------ */
/* Einträge-Ansicht (nur für den Klickenden sichtbar)                  */
/* ------------------------------------------------------------------ */

const titleName = (akte) => `${akte.name}${akte.dienstnummer ? ` (${akte.dienstnummer})` : ''}`;

function entryEmbed(entry, akte) {
  const t = TYPES[entry.typ];
  const fields = [];
  for (const f of t.fields) {
    const v = entry.daten[f.id];
    if (!v) continue;
    const isScore = f.type === 'select' && /^\d+$/.test(v);
    const value = isScore ? `${'▰'.repeat(+v)}${'▱'.repeat(10 - v)} **${v}/10**` : v;
    fields.push({ name: f.name, value: cut(value, 1024), inline: f.type !== 'paragraph' });
  }

  const meta = [`Erstellt von <@${entry.created_by}> · ${ts(entry.created_at)}`];
  if (entry.updated_at) meta.push(`Bearbeitet von <@${entry.updated_by}> · ${ts(entry.updated_at, 'R')}`);
  fields.push({ name: '\u200b', value: meta.join('\n') });

  return {
    color: t.color,
    author: { name: `${t.emoji} ${t.label} • Eintrag #${entry.id}` },
    title: cut(titleName(akte), 256),
    fields,
    footer: { text: `Akte #${akte.id} • Eintrag #${entry.id}` },
    timestamp: new Date(entry.created_at * 1000).toISOString(),
  };
}

const PAGE_SIZE = 10;

export function entriesView(akte, entries, typ = 'alle', page = 0) {
  if (typ !== 'alle' && !TYPES[typ]) typ = 'alle';
  const list = (typ === 'alle' ? entries : entries.filter((e) => e.typ === typ)).slice().reverse(); // neueste zuerst
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  page = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  const slice = list.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);

  const filterName = typ === 'alle' ? 'Alle Einträge' : `${TYPES[typ].emoji} ${TYPES[typ].label}`;
  const lines = slice.map(
    (e) =>
      `\`#${e.id}\` ${TYPES[e.typ]?.emoji ?? ''} **${TYPES[e.typ]?.label ?? e.typ}** – ${cut(summary(e), 70)}\n` +
      `-# ${ts(e.created_at, 'd')} · von <@${e.created_by}>${e.updated_at ? ' · bearbeitet' : ''}`,
  );
  const embed = {
    color: typ === 'alle' ? BRAND_COLOR : TYPES[typ].color,
    title: cut(`📋 ${titleName(akte)} – ${filterName}`, 256),
    description: cut(lines.join('\n'), 4096) || '*Keine Einträge vorhanden.*',
    footer: { text: `Seite ${page + 1}/${pages} • ${list.length} Einträge • Eintrag unten auswählen zum Öffnen` },
  };

  const components = [
    row(
      select(`view:f:${akte.id}`, 'Kategorie filtern …', [
        { value: 'alle', label: `Alle Einträge (${entries.length})`, emoji: '📋', default: typ === 'alle' },
        ...Object.entries(TYPES).map(([k, t]) => ({
          value: k,
          label: `${t.label} (${entries.filter((e) => e.typ === k).length})`,
          emoji: t.emoji,
          default: typ === k,
        })),
      ]),
    ),
  ];

  if (slice.length) {
    components.push(
      row(
        select(
          `view:o:${akte.id}:${typ}:${page}`,
          '🔍 Eintrag öffnen / bearbeiten …',
          slice.map((e) => ({
            value: String(e.id),
            label: cut(`#${e.id} ${TYPES[e.typ]?.label ?? e.typ}`, 100),
            description: cut(summary(e), 100),
            emoji: TYPES[e.typ]?.emoji ?? '📄',
          })),
        ),
      ),
    );
  }

  if (pages > 1) {
    components.push(
      row(
        button(`view:p:${akte.id}:${typ}:${page - 1}`, ButtonStyle.SECONDARY, '', '◀️', page === 0),
        button('view:x', ButtonStyle.SECONDARY, `${page + 1} / ${pages}`, '', true),
        button(`view:p:${akte.id}:${typ}:${page + 1}`, ButtonStyle.SECONDARY, '', '▶️', page >= pages - 1),
      ),
    );
  }
  return { content: '', embeds: [embed], components };
}

/** Einzelner Eintrag innerhalb der Ansicht. typ + page = Stelle in der Liste, zu der „Zurück“ führt. */
export function entryDetailView(entry, akte, typ = 'alle', page = 0) {
  const buttons = row(
    button(`entry:edit:${entry.id}`, ButtonStyle.SECONDARY, 'Bearbeiten', '📝'),
    button(`entry:del:${entry.id}`, ButtonStyle.DANGER, 'Löschen', '🗑️'),
    button(`view:p:${akte.id}:${typ}:${page}`, ButtonStyle.PRIMARY, 'Zurück zur Liste', '◀️'),
  );
  return { content: '', embeds: [entryEmbed(entry, akte)], components: [buttons] };
}
