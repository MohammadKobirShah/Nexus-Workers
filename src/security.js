const enc = new TextEncoder();
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function assert(ok, status, message) { if (!ok) throw new HttpError(status, message); }
export const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
function b64(bytes) { return Buffer.from(bytes).toString('base64url'); }
async function key(secret) {
  const bytes = await crypto.subtle.digest('SHA-256', enc.encode(secret));
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(data, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({name:'AES-GCM', iv}, await key(secret), enc.encode(JSON.stringify(data)));
  return b64(iv) + '.' + b64(new Uint8Array(cipher));
}
export async function unseal(value, secret) {
  try {
    assert(typeof value === 'string' && value.length < 16000, 403, 'Invalid playback token');
    const [iv, data, extra] = value.split('.');
    if (extra || !iv || !data) throw Error();
    const plain = await crypto.subtle.decrypt({name:'AES-GCM', iv:Buffer.from(iv,'base64url')}, await key(secret), Buffer.from(data,'base64url'));
    const result = JSON.parse(new TextDecoder().decode(plain));
    assert(result.exp > Date.now(), 403, 'Playback token expired; reopen the channel');
    return result;
  } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(403, 'Invalid playback token'); }
}
export async function equal(a, b) {
  const hash = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(s))));
  const [x,y] = await Promise.all([hash(a),hash(b)]);
  let diff=0; for(let i=0;i<x.length;i++) diff |= x[i]^y[i]; return diff===0;
}
export function publicUrl(input) {
  let u; try { u=new URL(input); } catch { throw new HttpError(400,'Invalid URL'); }
  assert(['http:','https:'].includes(u.protocol) && !u.username && !u.password,400,'Only HTTP(S) URLs without userinfo are supported');
  const h=u.hostname.toLowerCase().replace(/\.$/,'');
  assert(!u.hostname.endsWith('.') && h.includes('.') && !h.includes(':') && !h.startsWith('['),400,'Use a public IPv4 hostname or address');
  assert(!/(^|\.)(localhost|local|internal|test|invalid|example)$/.test(h),400,'Private/reserved host is not allowed');
  if (/^[\d.]+$/.test(h)) {
    const [a,b]=h.split('.').map(Number);
    assert(!(a===0 || a===10 || a===127 || a>=224 || (a===169&&b===254) || (a===172&&b>=16&&b<=31) || (a===192&&(b===168||b===0)) || (a===100&&b>=64&&b<=127) || (a===198&&(b===18||b===19))),400,'Private/reserved IP is not allowed');
  }
  u.hash=''; return u;
}
export function allowedUrl(input, hosts) {
  const u=publicUrl(input);
  assert(Array.isArray(hosts) && hosts.includes(u.host.toLowerCase()),403,'Portal API redirected to an unapproved host');
  return u;
}
export async function safeFetch(input, {hosts, allowPublicHosts=false, redirectNumericIp=false, headers={}, method='GET', fetcher=fetch}={}) {
  let url=String(input);
  for(let i=0;i<6;i++) {
    const u=allowPublicHosts ? publicUrl(url) : allowedUrl(url,hosts);
    // Workers cannot fetch literal IPs. Hand off only validated public IPs to the player.
    if(redirectNumericIp && /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) return {redirectUrl:u.href};
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),20000);
    let res;
    try { res=await fetcher(u.href,{method,headers,redirect:'manual',signal:controller.signal}); }
    catch { throw new HttpError(502,'Upstream connection failed or timed out'); }
    finally { clearTimeout(timer); }
    if ([301,302,303,307,308].includes(res.status)) {
      const location=res.headers.get('location'); await res.body?.cancel();
      assert(location,502,'Upstream redirect has no location');
      const next=new URL(location,u);
      // Never leak portal credentials to a different origin.
      if(next.origin!==u.origin) {
        headers=new Headers(headers); headers.delete('Authorization'); headers.delete('Cookie'); headers.delete('Referer');
      }
      url=next.href; continue;
    }
    return {response:res,url:u.href};
  }
  throw new HttpError(502,'Too many upstream redirects');
}
export async function limitedText(response, max=2*1024*1024) {
  if(!response.body) return '';
  const reader=response.body.getReader(); const chunks=[]; let length=0;
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;reader.cancel().catch(()=>{});},30000);
  let completed=false;
  try {
    while(true) {
      const {value,done}=await reader.read(); if(done){completed=true;break;}
      length+=value.length; assert(length<=max,502,'Upstream response too large'); chunks.push(value);
    }
    // A body cancelled by the deadline is not valid partial input.
    assert(!timedOut,504,'Upstream body timed out');
    assert(length<=max,502,'Upstream response too large');
    return Buffer.concat(chunks.map(v=>Buffer.from(v))).toString('utf8');
  } finally { clearTimeout(timer); if(!completed) await reader.cancel().catch(()=>{}); reader.releaseLock(); }
}
export async function rewriteHls(text, base, wrap) {
  assert(text.trimStart().startsWith('#EXTM3U'),502,'Invalid HLS manifest');
  const lines=[];
  for(const line of text.split(/\r?\n/)) {
    if(!line.trim()) { lines.push(line); continue; }
    if(!line.trimStart().startsWith('#')) { lines.push(await wrap(new URL(line.trim(),base).href)); continue; }
    let out='', last=0;
    for(const m of line.matchAll(/\bURI="([^"]+)"/g)) {
      out+=line.slice(last,m.index)+'URI="'+await wrap(new URL(m[1],base).href)+'"'; last=m.index+m[0].length;
    }
    lines.push(out+line.slice(last));
  }
  return lines.join('\n');
}
export function m3uText(s) { return String(s??'').replace(/[\r\n"\x00-\x1f]/g,' ').trim(); }
