// Einstieg: Discord schickt jede Interaktion (Befehl, Klick, Formular) als HTTP-Anfrage an diesen Worker.
import { errorText, InteractionType, pong, reply } from './discord.js';
import * as akten from './handlers/akten.js';
import * as setup from './handlers/setup.js';
import { verifyDiscordRequest } from './verify.js';

const COMMANDS = {
  aufbau: setup.aufbauCommand,
  panel: setup.panelCommand,
};

// customId = "<bereich>:<aktion>[:<weitere Werte>]" → die weiteren Werte gehen als Argumente an den Handler
const COMPONENTS = {
  'panel:select': akten.panelSelect,
  'akte:view': akten.akteViewButton,
  'akte:edit': akten.akteEditButton,
  'akte:del': akten.akteDeleteButton,
  'akte:delok': akten.akteDeleteConfirm,
  'entry:edit': akten.entryEditButton,
  'entry:del': akten.entryDeleteButton,
  'entry:delok': akten.entryDeleteConfirm,
  'view:f': akten.viewFilter,
  'view:p': akten.viewPage,
  'view:o': akten.viewOpen,
  cancel: akten.cancel,
};

const MODALS = {
  'aufbau:modal': setup.aufbauSubmit,
  'panel:modal': setup.panelModalSubmit,
  'akte:new': akten.akteNew,
  'akte:save': akten.akteSave,
  'entry:new': akten.entryNew,
  'entry:save': akten.entrySave,
  'find:entry': akten.findEntry,
  'find:akte': akten.findAkte,
  'find:search': akten.search,
};

async function route(interaction, ctx) {
  if (!interaction.guild_id) return reply('❌ Dieser Bot funktioniert nur auf Servern.');
  if (interaction.type === InteractionType.COMMAND) {
    return (await COMMANDS[interaction.data.name]?.(interaction, ctx)) ?? reply('❌ Unbekannter Befehl.');
  }
  const [scope, action, ...args] = interaction.data.custom_id.split(':');
  const handlers = interaction.type === InteractionType.MODAL_SUBMIT ? MODALS : COMPONENTS;
  const handler = handlers[action ? `${scope}:${action}` : scope];
  return (await handler?.(interaction, ctx, ...args)) ?? reply('❌ Diese Aktion gibt es nicht mehr.');
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'GET') return new Response('BCPP Aktenverwaltung läuft ✅');
    if (request.method !== 'POST') return new Response('Nicht erlaubt', { status: 405 });

    const body = await request.text();
    const signature = request.headers.get('x-signature-ed25519');
    const timestamp = request.headers.get('x-signature-timestamp');
    if (!(await verifyDiscordRequest(env.DISCORD_PUBLIC_KEY, signature, timestamp, body))) {
      return new Response('Ungültige Signatur', { status: 401 });
    }

    const interaction = JSON.parse(body);
    if (interaction.type === InteractionType.PING) return pong();
    try {
      return await route(interaction, ctx);
    } catch (err) {
      return reply(errorText(err, interaction.data.custom_id ?? interaction.data.name));
    }
  },
};
