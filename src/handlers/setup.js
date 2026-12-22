// /aufbau und /panel
import * as db from '../db.js';
import { missingBotPerms, requireAccess } from '../access.js';
import { ChannelType, deferred, hasPerm, modalValues, Perm, rest, restOrNull, showModal, UserError } from '../discord.js';
import { buildModal, panelMessage } from '../ui.js';

const FORUM_PERMS = ['ViewChannel', 'SendMessages', 'SendMessagesInThreads', 'EmbedLinks', 'ReadMessageHistory', 'ManageThreads'];
const PANEL_PERMS = ['ViewChannel', 'SendMessages', 'EmbedLinks'];

/* ---------------------------- /aufbau ----------------------------- */

const AUFBAU_FIELDS = [
  {
    id: 'forum',
    label: 'Forum für die Personalakten',
    description: 'In diesem Forum wird für jeden Beamten ein eigener Post angelegt.',
    type: 'forum',
    required: true,
  },
  {
    id: 'rollen',
    label: 'Rollen mit Zugriff (Highteam)',
    description: 'Nur diese Rollen (und Administratoren) dürfen das Panel benutzen.',
    type: 'role',
    required: true,
    maxValues: 25,
  },
];

export async function aufbauCommand(interaction) {
  const cfg = await db.getConfig(interaction.guild_id);
  const values = {};
  if (cfg) {
    // Bisherige Auswahl vorausfüllen, aber nur, was es auf dem Server noch gibt
    const [forum, roles] = await Promise.all([
      restOrNull('GET', `/channels/${cfg.forum_channel_id}`),
      rest('GET', `/guilds/${interaction.guild_id}/roles`),
    ]);
    values.forum = forum?.id;
    values.rollen = cfg.access_role_ids.filter((id) => roles.some((r) => r.id === id));
  }
  return showModal(buildModal('aufbau:modal', 'Aktenverwaltung einrichten', AUFBAU_FIELDS, values));
}

export function aufbauSubmit(interaction, ctx) {
  if (!hasPerm(interaction, Perm.ManageGuild)) {
    throw new UserError('Nur Nutzer mit „Server verwalten“ dürfen den Bot einrichten.');
  }
  const { forum: [forumId] = [], rollen: roles = [] } = modalValues(interaction);
  if (interaction.data.resolved?.channels?.[forumId]?.type !== ChannelType.FORUM) {
    throw new UserError('Bitte wähle einen **Forum**-Kanal aus.');
  }

  return deferred(ctx, interaction, async () => {
    await db.saveConfig(interaction.guild_id, { forumChannelId: forumId, accessRoleIds: roles });

    // Sieht der Bot das Forum gar nicht, fehlt ihm mindestens „Kanal ansehen“
    const forum = await restOrNull('GET', `/channels/${forumId}`);
    const missing = forum ? await missingBotPerms(forum, FORUM_PERMS) : ['ViewChannel'];

    const fields = [
      { name: '📂 Akten-Forum', value: `<#${forumId}>`, inline: true },
      { name: '🔒 Zugriff', value: roles.map((r) => `<@&${r}>`).join(' ') || 'nur Administratoren', inline: true },
    ];
    if (missing.length) {
      fields.push({
        name: '⚠️ Fehlende Bot-Rechte im Forum',
        value: `Bitte dem Bot im Forum diese Rechte geben:\n\`${missing.join('`, `')}\``,
      });
    }
    return {
      embeds: [
        {
          color: missing.length ? 0xf59e0b : 0x16a34a,
          title: '✅ Einrichtung gespeichert',
          description: 'Als Nächstes **/panel** ausführen, um das Akten-Panel in einen (privaten) Kanal zu schicken.',
          fields,
        },
      ],
    };
  });
}

/* ----------------------------- /panel ----------------------------- */

export async function panelCommand(interaction, ctx) {
  await requireAccess(interaction);
  const channelId = interaction.data.options?.find((o) => o.name === 'kanal_id')?.value;
  if (channelId) return sendPanel(interaction, ctx, channelId);

  const field = {
    id: 'kanal_id',
    label: 'Kanal-ID',
    description: 'Rechtsklick auf den Kanal → „Kanal-ID kopieren“ (Entwicklermodus)',
    type: 'short',
    required: true,
    max: 40,
    placeholder: 'z. B. 123456789012345678',
  };
  return showModal(buildModal('panel:modal', 'Panel senden', [field], { kanal_id: interaction.channel_id }));
}

export async function panelModalSubmit(interaction, ctx) {
  await requireAccess(interaction);
  return sendPanel(interaction, ctx, modalValues(interaction).kanal_id);
}

function sendPanel(interaction, ctx, raw) {
  const id = String(raw).match(/\d{17,20}/)?.[0];
  if (!id) throw new UserError('Das ist keine gültige Kanal-ID.');

  return deferred(ctx, interaction, async () => {
    const channel = await restOrNull('GET', `/channels/${id}`);
    if (channel?.guild_id !== interaction.guild_id) {
      throw new UserError(`Kanal \`${id}\` wurde auf diesem Server nicht gefunden (oder der Bot darf ihn nicht sehen).`);
    }
    if (![ChannelType.TEXT, ChannelType.ANNOUNCEMENT].includes(channel.type)) {
      throw new UserError('Das Panel kann nur in einen normalen Text-Kanal geschickt werden.');
    }
    const missing = await missingBotPerms(channel, PANEL_PERMS);
    if (missing.length) throw new UserError(`Dem Bot fehlen in <#${id}> diese Rechte: \`${missing.join('`, `')}\``);

    const msg = await rest('POST', `/channels/${id}/messages`, panelMessage());
    await db.setPanel(interaction.guild_id, id, msg.id);
    return `✅ Panel wurde in <#${id}> geschickt: https://discord.com/channels/${interaction.guild_id}/${id}/${msg.id}`;
  });
}
