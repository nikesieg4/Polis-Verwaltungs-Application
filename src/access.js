import { env } from 'cloudflare:workers';
import * as db from './db.js';
import { hasPerm, Perm, rest, UserError } from './discord.js';

/** Lädt die Server-Konfiguration und prüft, ob der Nutzer Highteam-Zugriff hat. */
export async function requireAccess(interaction) {
  const cfg = await db.getConfig(interaction.guild_id);
  if (!cfg?.forum_channel_id) {
    throw new UserError('Der Bot ist auf diesem Server noch nicht eingerichtet. Ein Admin muss zuerst **/aufbau** ausführen.');
  }
  const roles = interaction.member.roles;
  if (!hasPerm(interaction, Perm.Administrator) && !cfg.access_role_ids.some((r) => roles.includes(r))) {
    throw new UserError('🔒 Kein Zugriff. Nur das Highteam der Polizei darf die Personalakten verwalten.');
  }
  return cfg;
}

/** Prüft fehlende Bot-Rechte in einem Kanal und gibt deren Namen zurück. */
export async function missingBotPerms(channel, names) {
  const botId = env.DISCORD_APPLICATION_ID; // bei Discord dieselbe ID wie der Bot-Nutzer
  const [roles, me] = await Promise.all([
    rest('GET', `/guilds/${channel.guild_id}/roles`),
    rest('GET', `/guilds/${channel.guild_id}/members/${botId}`),
  ]);
  const mine = [channel.guild_id, ...me.roles]; // @everyone hat die ID des Servers
  let have = roles.filter((r) => mine.includes(r.id)).reduce((p, r) => p | BigInt(r.permissions), 0n);
  if (have & Perm.Administrator) return [];

  // Kanalrechte in Discords Reihenfolge: @everyone, dann alle Rollen zusammen, dann der Bot selbst
  const overwrites = channel.permission_overwrites ?? [];
  const apply = (list) => {
    const bits = (key) => list.reduce((p, o) => p | BigInt(o[key]), 0n);
    have = (have & ~bits('deny')) | bits('allow');
  };
  apply(overwrites.filter((o) => o.id === channel.guild_id));
  apply(overwrites.filter((o) => me.roles.includes(o.id)));
  apply(overwrites.filter((o) => o.id === botId));
  return names.filter((n) => !(have & Perm[n]));
}
