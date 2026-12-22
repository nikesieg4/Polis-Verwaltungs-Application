<p align="center"><img src="assets/branding/banner.png" alt="BCPP Aktenverwaltung" width="680"></p>

# 🚔 BCPP Aktenverwaltung

Discord-Bot für die **Ingame-Personalakten des Berlin City Polizeipräsidiums**.
Jeder Beamte bekommt einen eigenen Post in einem Forum. Das Highteam verwaltet alles über ein Panel mit Dropdown-Menü.

Der Bot funktioniert auf **jedem Server**, auf den er eingeladen wird. Jeder Server richtet sich mit `/aufbau` selbst ein.

## ⚡ Betrieb auf Cloudflare

Der Bot läuft als **Cloudflare Worker** mit **D1-Datenbank**. Ein eigener Server ist nicht nötig.
Discord schickt jeden Befehl und jeden Klick direkt an den Worker. Weil keine Dauerverbindung besteht,
steht der Bot in der Mitgliederliste als **offline**. Er antwortet trotzdem.

Jeder Push auf den Hauptbranch spielt den Bot über GitHub Actions neu aus (`.github/workflows/deploy.yml`):
Token prüfen, Datenbank aktualisieren, Worker ausspielen, Slash-Befehle registrieren und die Adresse bei Discord eintragen.

**Einmalig nötig** sind drei Secrets unter *Settings → Secrets and variables → Actions*:

| Secret | Wert |
|---|---|
| `DISCORD_BOT_TOKEN` | Developer Portal → Bot → Reset Token |
| `CLOUDFLARE_API_TOKEN` | API-Token mit *Workers Scripts: Edit* und *D1: Edit* |
| `CLOUDFLARE_ACCOUNT_ID` | Account-ID aus dem Cloudflare-Dashboard |

### Umzug vom alten Server

`scripts/umzug.mjs` läuft einmalig auf dem alten Server und kopiert Akten, Einträge und Einstellungen aus
`/opt/bcpp-bot/data/bcpp.db` nach D1. Die alte Datei bleibt unverändert.

**Einladungslink:**
https://discord.com/oauth2/authorize?client_id=1574700107566284830&scope=bot%20applications.commands&permissions=326417599488

## 🧭 Einrichtung in Discord

1. **`/aufbau`** (braucht „Server verwalten“) – Formular:
   - **Forum**, in dem die Personalakten angelegt werden
   - **Rollen** (mehrere möglich), die das Panel benutzen dürfen
2. **`/panel`** – fragt nach der **Kanal-ID** und schickt das Panel dorthin (am besten in einen privaten Highteam-Kanal).

## 📂 Funktionen im Panel

| | Funktion | Inhalt |
|---|---|---|
| 👮 | Personalakte anlegen | Beamter (Dropdown mit Server-Mitgliedern), Abteilung, Rang, Ingame-Name, Beschreibung |
| ⚠️ | Warn | Grund, Details, Dauer |
| 🔨 | Bann | Grund, Dauer, Details |
| 📢 | Meldung / Info | Art (Meldung oder Info), Betreff, Beschreibung, Melder/Beteiligte |
| ✅ | Positiver Eintrag | Titel, Beschreibung |
| ❌ | Negativer Eintrag | Titel, Beschreibung |
| 📝 | Bearbeitung | Jeden Eintrag über seine Nummer bearbeiten oder löschen |
| 🔍 | Wichtige Merkmale | Fähigkeit / Stärke / Auffälligkeit |
| 🕒 | Dienstverhalten | Aktivität, Zuverlässigkeit, Verhalten (1–10), Bemerkung |
| 🎓 | Ausbildungen | Schulung/Prüfung, Ergebnis, Prüfer |
| 🗂️ | Stammdaten bearbeiten | Abteilung, Rang, Beschreibung usw. ändern |
| 🔎 | Akte suchen | Nach Ingame-/Discord-Name, Dienstnummer oder `15|04` |

**Abteilungen:** 15 – Polizei · 20 – Kripo · 25 – SEK.
Der Forum-Beitrag heißt wie der **Discord-Name** des Beamten auf dem Server.
Ändert jemand seinen Namen, passt der Bot den Titel beim nächsten Eintrag automatisch an.
Bei Warn, Bann usw. stehen im Dropdown **nur Beamte mit Personalakte** (bei mehr als 25 Akten: Mitgliedersuche, Leute ohne Akte werden abgelehnt).

Jeder Beamte hat **einen** Forum-Post mit seiner **Übersicht**: Stammdaten, Zähler aller Einträge, letztes Dienstverhalten, Ausbildungen, Merkmale und die letzten Einträge.
Sie aktualisiert sich automatisch.

Über den Button **📋 Einträge anzeigen** in der Akte öffnet sich eine Liste, die nur du siehst. Die Einträge stehen also nicht unter der Akte.
Dort kannst du nach Kategorie filtern, blättern, einen Eintrag im Log-Stil öffnen und ihn **bearbeiten** oder **löschen**.

🔒 Alle Aktionen prüfen die Highteam-Rollen aus `/aufbau` (Administratoren haben immer Zugriff).

## 🗄️ Datenbank

Cloudflare D1 `bcpp`. Änderungen am Aufbau kommen als neue Datei in `migrations/` und werden beim Deploy angewendet.

## Entwicklung

```bash
npm ci
npm test         # startet den Worker lokal und spielt alle Abläufe gegen ein nachgebautes Discord durch
npm run check    # baut den Worker, ohne ihn auszuspielen
```

Logs des laufenden Bots: Cloudflare-Dashboard → *Workers & Pages* → `bcpp-aktenverwaltung` → *Logs*.
