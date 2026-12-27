// The integration supplies the hex text as a header. Hash that text, not the raw bytes.
function hex(bytes: Uint8Array) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export async function createLeadKey() {
  const secret = hex(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return {secret, code: 'bron1-' + hex(new Uint8Array(digest))};
}
