const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));

let cached; // { hex, key }

/** Prüft die Ed25519-Signatur, die Discord jeder Interaktion mitgibt. */
export async function verifyDiscordRequest(publicKey, signature, timestamp, body) {
  if (!publicKey || !timestamp || !/^[0-9a-f]{128}$/i.test(signature ?? '')) return false;
  if (cached?.hex !== publicKey) {
    cached = {
      hex: publicKey,
      key: await crypto.subtle.importKey('raw', hexToBytes(publicKey), { name: 'Ed25519' }, false, ['verify']),
    };
  }
  return crypto.subtle.verify(
    { name: 'Ed25519' },
    cached.key,
    hexToBytes(signature),
    new TextEncoder().encode(timestamp + body),
  );
}
