// Verbindet den Bot bei Discord mit dem Cloudflare Worker. Läuft in GitHub Actions bei jedem Deploy.
//   node scripts/discord.mjs secrets <datei>      Token prüfen, Secrets für den Worker in eine Datei schreiben
//   node scripts/discord.mjs verbinden <url>      Slash-Befehle registrieren, Interactions-Adresse eintragen
// Braucht: DISCORD_BOT_TOKEN
import { readFileSync, writeFileSync } from 'node:fs';

const API = process.env.DISCORD_API ?? 'https://discord.com/api/v10';
const file = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const token = process.env.DISCORD_BOT_TOKEN?.trim();
const appId = file('wrangler.toml').match(/^DISCORD_APPLICATION_ID\s*=\s*"(\d+)"/m)[1];

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

async function discord(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
}

async function writeSecrets(target) {
  const { ok, status, data } = await discord('GET', '/applications/@me');
  if (status === 401) fail('DISCORD_BOT_TOKEN ist ungültig. Im Developer Portal unter Bot → Reset Token neu erzeugen und das Secret ersetzen.');
  if (!ok) fail(`Discord antwortet mit Fehler ${status}. Bitte den Lauf später neu starten.`);
  if (data.id !== appId) fail(`DISCORD_BOT_TOKEN gehört zu einem anderen Bot („${data.name}“). Gebraucht wird der Token der Anwendung ${appId}.`);
  writeFileSync(target, JSON.stringify({ DISCORD_BOT_TOKEN: token, DISCORD_PUBLIC_KEY: data.verify_key }), { mode: 0o600 });
  console.log(`✅ Token gehört zu „${data.name}“`);
}

async function connect(url) {
  const commands = await discord('PUT', `/applications/${appId}/commands`, JSON.parse(file('src/commands.json')));
  if (!commands.ok) fail(`Slash-Befehle nicht registriert (${commands.status}): ${JSON.stringify(commands.data)}`);
  console.log(`✅ Befehle: ${commands.data.map((c) => `/${c.name}`).join(', ')}`);

  // Discord ruft die Adresse beim Eintragen testweise auf. Direkt nach dem Deploy kann das noch scheitern.
  for (let attempt = 1; ; attempt++) {
    const res = await discord('PATCH', '/applications/@me', { interactions_endpoint_url: url });
    if (res.ok) break;
    if (attempt === 6) fail(`Discord akzeptiert die Adresse ${url} nicht (${res.status}): ${JSON.stringify(res.data)}`);
    await new Promise((r) => setTimeout(r, 5000));
  }
  console.log(`✅ Discord schickt Interaktionen jetzt an ${url}`);
}

if (!token) fail('Secret DISCORD_BOT_TOKEN fehlt (GitHub → Settings → Secrets and variables → Actions).');
const [command, arg] = process.argv.slice(2);
if (command === 'secrets' && arg) await writeSecrets(arg);
else if (command === 'verbinden' && arg) await connect(arg);
else fail('Benutzung: node scripts/discord.mjs secrets <datei> | verbinden <url>');
