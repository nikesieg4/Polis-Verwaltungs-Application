// Discord-Anbindung über HTTP (kein Gateway, kein discord.js – läuft so auf Cloudflare Workers).
import { env } from 'cloudflare:workers';

const api = () => env.DISCORD_API ?? 'https://discord.com/api/v10';

export const InteractionType = { PING: 1, COMMAND: 2, COMPONENT: 3, MODAL_SUBMIT: 5 };
const ResponseType = { PONG: 1, MESSAGE: 4, DEFER_MESSAGE: 5, DEFER_UPDATE: 6, UPDATE: 7, MODAL: 9 };
export const ChannelType = { TEXT: 0, ANNOUNCEMENT: 5, FORUM: 15 };
export const ButtonStyle = { PRIMARY: 1, SECONDARY: 2, DANGER: 4 };
const EPHEMERAL = 64;

export const Perm = {
  Administrator: 1n << 3n,
  ManageGuild: 1n << 5n,
  ViewChannel: 1n << 10n,
  SendMessages: 1n << 11n,
  EmbedLinks: 1n << 14n,
  ReadMessageHistory: 1n << 16n,
  ManageThreads: 1n << 34n,
  SendMessagesInThreads: 1n << 38n,
};

/** Fehler, dessen Text der Nutzer sehen soll. */
export class UserError extends Error {}

/* ------------------------------------------------------------------ */
/* Antworten auf Interaktionen                                         */
/* ------------------------------------------------------------------ */

const json = (data) => Response.json(data);
const toData = (content) => ({
  allowed_mentions: { parse: [] },
  ...(typeof content === 'string' ? { content } : content),
});

export const pong = () => json({ type: ResponseType.PONG });
/** Antwort, die nur der Klickende sieht */
export const reply = (content) => json({ type: ResponseType.MESSAGE, data: { ...toData(content), flags: EPHEMERAL } });
/** Ersetzt die Nachricht, in der geklickt wurde */
export const update = (content) => json({ type: ResponseType.UPDATE, data: toData(content) });
export const showModal = (modal) => json({ type: ResponseType.MODAL, data: modal });

/** Text für den Nutzer; unerwartete Fehler landen zusätzlich im Log. */
export function errorText(err, where) {
  if (err instanceof UserError) return `❌ ${err.message}`;
  console.error(`[Fehler] ${where}:`, err);
  const hint = err.code === 50013 ? ' (dem Bot fehlen Rechte in diesem Kanal)' : '';
  return `❌ Es ist ein Fehler aufgetreten${hint}. Bitte erneut versuchen.`;
}

/**
 * Discord wartet nur 3 Sekunden auf eine Antwort. Deshalb sofort bestätigen und die Arbeit im Hintergrund erledigen.
 * work() liefert die endgültige Antwort. inPlace = die angeklickte Nachricht ersetzen statt neu zu antworten.
 */
export function deferred(ctx, interaction, work, { inPlace = false } = {}) {
  const run = async () => {
    let result;
    try {
      result = await work();
    } catch (err) {
      result = { content: errorText(err, interaction.data.custom_id ?? interaction.data.name), embeds: [], components: [] };
    }
    await rest('PATCH', `/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`, toData(result));
  };
  ctx.waitUntil(run().catch((err) => console.error('[Antwort]', err.message)));
  return json(inPlace ? { type: ResponseType.DEFER_UPDATE } : { type: ResponseType.DEFER_MESSAGE, data: { flags: EPHEMERAL } });
}

/* ------------------------------------------------------------------ */
/* REST                                                                */
/* ------------------------------------------------------------------ */

export class DiscordError extends Error {
  constructor(status, body, method, path) {
    super(`Discord ${status} bei ${method} ${path.replace(/(\/webhooks\/\d+\/)[^/]+/, '$1…')}: ${body.slice(0, 300)}`);
    this.status = status;
    try {
      this.code = JSON.parse(body).code;
    } catch {
      /* keine JSON-Antwort */
    }
  }
}

const MAX_RETRY_WAIT_S = 5;

export async function rest(method, path, body, reason) {
  const headers = {
    authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
    'user-agent': 'DiscordBot (https://github.com/nikesieg4/Polis-Verwaltungs-Application, 2.0)',
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (reason) headers['x-audit-log-reason'] = encodeURIComponent(reason);

  for (let attempt = 1; ; attempt++) {
    const res = await fetch(api() + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.ok) return res.status === 204 ? null : res.json();
    const text = await res.text();
    const wait = Number(res.headers.get('retry-after') ?? 1);
    // Lange Sperren (z. B. nur 2 Umbenennungen pro 10 Minuten) nicht abwarten
    if (res.status !== 429 || attempt >= 3 || wait > MAX_RETRY_WAIT_S) throw new DiscordError(res.status, text, method, path);
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
}

/** Wie rest(), liefert aber null, wenn es das Ziel nicht (mehr) gibt oder der Bot es nicht sehen darf. */
export async function restOrNull(method, path) {
  try {
    return await rest(method, path);
  } catch (err) {
    if (err.status === 404 || err.status === 403) return null;
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Kleine Helfer                                                       */
/* ------------------------------------------------------------------ */

export const userId = (interaction) => interaction.member.user.id;
export const memberName = (member, user = member.user) => member.nick || user.global_name || user.username;
export const hasPerm = (interaction, perm) => {
  const have = BigInt(interaction.member?.permissions ?? 0);
  return (have & Perm.Administrator) !== 0n || (have & perm) !== 0n;
};

export const row = (...components) => ({ type: 1, components });
export const button = (custom_id, style, label, emoji, disabled = false) => ({
  type: 2,
  custom_id,
  style,
  disabled,
  ...(label ? { label } : {}),
  ...(emoji ? { emoji: { name: emoji } } : {}),
});
export const select = (custom_id, placeholder, options) => ({
  type: 3,
  custom_id,
  placeholder,
  options: options.map(({ emoji, ...o }) => ({ ...o, ...(emoji ? { emoji: { name: emoji } } : {}) })),
});

/** Werte eines abgeschickten Formulars: Textfelder als String, Auswahlmenüs als Liste */
export function modalValues(interaction) {
  const out = {};
  for (const { component } of interaction.data.components ?? []) {
    if (component) out[component.custom_id] = component.values ?? component.value ?? '';
  }
  return out;
}
