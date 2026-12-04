const utf8 = new TextEncoder();
const sigHex = v=>Array.from(new Uint8Array(v), b=>b.toString(16).padStart(2,'0')).join('');
const sigBytes = hex=>Uint8Array.from(hex.match(/../g),part=>parseInt(part,16));
async function macKey(secret) {
  return crypto.subtle.importKey('raw',utf8.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
export function hasSecret(env) {
  return typeof env.WEBHOOK_SECRET==='string' && env.WEBHOOK_SECRET.length>=32;
}
export async function keyedHash(secret, text) {
  return sigHex(await crypto.subtle.sign('HMAC', await macKey(secret), utf8.encode(text)));
}
export async function makeSignedHeaders(secret, raw, now=Date.now()) {
  const stamp=String(Math.floor(now/1000));
  return {'content-type':'application/json','x-webhook-timestamp':stamp,
    'x-webhook-signature':'sha256='+await keyedHash(secret,stamp+'.'+raw)};
}
export async function verifyEnvelope(secret, headers, raw, now=Date.now()) {
  const get = name => typeof headers.get === 'function' ? headers.get(name) : headers[name];
  const stamp = get('x-webhook-timestamp') || '';
  const sig = /^sha256=([a-f0-9]{64})$/.exec(get('x-webhook-signature')||'');
  if (!sig || !/^\d{10}$/.test(stamp) || Math.abs(Math.floor(now/1000)-Number(stamp))>300) return false;
  return crypto.subtle.verify('HMAC',await macKey(secret),sigBytes(sig[1]),utf8.encode(stamp+'.'+raw));
}
