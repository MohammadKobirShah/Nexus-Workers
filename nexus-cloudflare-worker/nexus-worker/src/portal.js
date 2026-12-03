import {createHash} from 'node:crypto';
import {assert, safeFetch, limitedText, publicUrl, HttpError} from './security.js';
export const UA='Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3';
const digest=(type,value)=>createHash(type).update(value).digest('hex').toUpperCase();
export function portalConfig(data) {
  const url=publicUrl(String(data.url||'').trim());
  url.search=''; url.hash='';
  let path=url.pathname.replace(/\/+$/,'');
  let endpoints=[];
  if(/\/(server\/load|portal)\.php$/.test(path)) endpoints=[url.origin+path];
  else {
    path=path.replace(/\/c$/,'');
    endpoints=path.endsWith('/stalker_portal') ? [url.origin+path+'/server/load.php',url.origin+path.replace(/\/stalker_portal$/,'')+'/server/load.php'] : [url.origin+path+'/stalker_portal/server/load.php',url.origin+path+'/server/load.php',url.origin+path+'/portal.php'];
  }
  const mac=String(data.mac||'').trim().toUpperCase();
  assert(/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac),400,'Enter a valid authorized device MAC address');
  const model=String(data.model||'MAG250').trim();
  assert(/^[\w-]{1,40}$/.test(model),400,'Invalid device model');
  const hosts=[url.host.toLowerCase()];
  for(const host of String(data.streamHosts||'').split(/[\s,]+/).filter(Boolean)) {
    const u=publicUrl('https://'+host);
    assert(u.pathname==='/'&&!u.search,400,'Stream hosts must be exact hostnames, optionally with a port');
    hosts.push(u.host.toLowerCase());
  }
  assert(hosts.length<=33,400,'At most 32 additional stream hosts');
  const extras={};
  for(const k of ['sn','device_id','device_id2','signature']) {
    if(data[k]) { assert(/^[\w-]{1,128}$/.test(data[k]),400,'Invalid device field: '+k); extras[k]=data[k]; }
  }
  return {url:url.href,mac,model,extras,hosts:[...new Set(hosts)],endpoints,proxy:data.proxy!==false};
}
export function listOf(value) {
  let v=value?.js??value;
  if(Array.isArray(v)) return v;
  if(Array.isArray(v?.data)) return v.data;
  if(Array.isArray(value?.data)) return value.data;
  if(v&&typeof v==='object') {
    const vals=Object.values(v);
    if(vals.length && vals.every(x=>x&&typeof x==='object'&&!Array.isArray(x)) && vals.some(x=>'cmd' in x||'name' in x||'title' in x)) return vals;
  }
  return [];
}
export class Portal {
  constructor(config,fetcher=fetch) { this.c={...config}; this.fetcher=fetcher; }
  headers() {
    const c=this.c;
    const h={'User-Agent':UA,'X-User-Agent':'Model: '+c.model+'; Link: WiFi','Accept':'*/*','Cookie':'mac='+encodeURIComponent(c.mac)+'; stb_lang=en; timezone=GMT','Referer':c.base||new URL('/c/',c.url).href};
    if(c.token) h.Authorization='Bearer '+c.token;
    return h;
  }
  async call(action,params={},endpoint=this.c.endpoint) {
    const u=new URL(endpoint); u.search=new URLSearchParams({type:'itv',action,JsHttpRequest:'1-xml',...params}).toString();
    // Portal API redirects are restricted to the portal host, not arbitrary stream hosts.
    const {response}=await safeFetch(u.href,{hosts:[new URL(this.c.url).host],headers:this.headers(),fetcher:this.fetcher});
    if([401,403].includes(response.status)) { await response.body?.cancel(); throw new HttpError(401,'Portal authorization expired or denied'); }
    if(!response.ok) { await response.body?.cancel(); throw new HttpError(502,'Portal returned HTTP '+response.status); }
    try { return JSON.parse(await limitedText(response,16*1024*1024)); }
    catch(e) { if(e instanceof HttpError) throw e; throw new HttpError(502,'Portal returned invalid JSON'); }
  }
  async profile() {
    const c=this.c, x=c.extras||{};
    const sn=x.sn||digest('md5',c.mac).slice(0,13);
    const id=x.device_id||digest('sha256',c.mac);
    const data=await this.call('get_profile',{type:'stb',hd:'1',sn,stb_type:c.model,device_id:id,device_id2:x.device_id2||id,signature:x.signature||digest('sha256',sn+c.mac),timestamp:String(Math.floor(Date.now()/1000)),metrics:JSON.stringify({mac:c.mac,sn:x.sn||digest('md5',c.mac),model:c.model,type:'STB',random:crypto.randomUUID()})});
    const p=data.js??data;
    assert(p&&typeof p==='object'&&p.id,401,'Portal profile is not authorized; check the registered device details');
    this.c.profile={id:String(p.id),name:p.name||p.fname||p.login||'',expiry:p.expire_billing_date||'',tariff:typeof p.tariff_plan==='object'?p.tariff_plan?.name||'':''};
  }
  async connect() {
    this.c.token=''; let last;
    for(const endpoint of this.c.endpoints) {
      this.c.endpoint=endpoint; this.c.base=endpoint.replace(/\/(server\/load|portal)\.php$/,'/c/');
      try {
        const d=await this.call('handshake',{type:'stb',prehash:this.c.mac,token:''});
        const token=d.js?.token||d.token;
        assert(typeof token==='string'&&token,401,'Portal handshake did not return a token');
        this.c.token=token;
      } catch(e) { last=e; continue; }
      await this.profile(); this.c.verifiedAt=Date.now(); return this.c;
    }
    throw last||new HttpError(502,'Could not connect to portal');
  }
  async ensure() {
    if(this.c.token && Date.now()-(this.c.verifiedAt||0)<120000) return;
    if(this.c.token) { try { await this.profile(); this.c.verifiedAt=Date.now(); return; } catch {} }
    await this.connect();
  }
  async authorized(action,params={}) {
    await this.ensure();
    try { return await this.call(action,params); }
    catch(e) { if(e.status!==401) throw e; await this.connect(); return this.call(action,params); }
  }
  async genres() {
    for(const action of ['get_genres','get_all_genres']) {
      try { const rows=listOf(await this.authorized(action)); if(rows.length) return Object.fromEntries(rows.map(g=>[String(g.id??g.genre_id??0),g.title||g.name||'General'])); }
      catch(e) { if(e.status===401) throw e; }
    }
    return {};
  }
  normalize(ch,i,genres) {
    const gid=String(ch.tv_genre_id??ch.genre_id??0);
    let logo='';
    if(ch.logo) {
      try {
        const root=this.c.endpoint.replace(/\/(server\/load|portal)\.php$/,'');
        const candidate=new URL(ch.logo.startsWith('/')||/^https?:/.test(ch.logo)?ch.logo:root+'/misc/logos/320/'+ch.logo,this.c.url);
        logo=publicUrl(candidate.href).href;
      } catch {}
    }
    return {id:String(ch.id??ch.channel_id??i),name:String(ch.name||ch.title||'Channel '+(i+1)),cmd:String(ch.cmd||''),logo,genre:String(genres[gid]||'General'),number:Number(ch.number)||i+1};
  }
  async resolve(cmd) {
    assert(cmd,502,'Channel has no stream command');
    // Always ask create_link first: even HTTP localhost commands may be portal placeholders.
    let value;
    try { const d=await this.authorized('create_link',{cmd,forced_storage:'undefined',disable_ad:'1'}); value=d.js?.cmd||d.js?.url||d.cmd||d.url; }
    catch(e) { if(e.status===401) throw e; }
    if(!value) value=cmd;
    const match=String(value).match(/https?:\/\/[^\s"']+/i);
    assert(match,502,'Portal did not return a playable HTTP(S) stream');
    // URL allowlisting in the proxy rejects localhost placeholders if resolution failed.
    return match[0];
  }
}
