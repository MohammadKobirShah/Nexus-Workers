import {HttpError,assert,random,equal,seal,unseal,publicUrl,safeFetch,limitedText,rewriteHls,m3uText} from './security.js';
import {Portal,portalConfig,listOf,UA} from './portal.js';
import {page} from './ui.js';

const json=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers}});
const now=()=>Date.now();
export default {
  async fetch(request,env) {
    // Keep bearer playlist URLs, portal credentials, and query strings out of application logs.
    const id=env.NEXUS.idFromName('installation');
    return env.NEXUS.get(id).fetch(request);
  }
};
export class NexusStore {
  constructor(state,env) {
    this.state=state; this.env=env; this.sql=state.storage.sql; this.tail=Promise.resolve();
    this.sql.exec('CREATE TABLE IF NOT EXISTS channels (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS staging (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    state.blockConcurrencyWhile(async()=>{
      if(!await state.storage.get('playlistKey')) await state.storage.put('playlistKey',random());
      // Reuse an existing deployment secret once, so previously issued playback links continue working.
      if(!await state.storage.get('playbackSecret')) await state.storage.put('playbackSecret',env.APP_SECRET?.length>=32 ? env.APP_SECRET : random());
    });
  }
  serial(fn) {
    const p=this.tail.then(fn,fn); this.tail=p.catch(()=>{}); return p;
  }
  async fetch(request) {
    try {
      const res=await this.route(request);
      const headers=new Headers(res.headers);
      headers.set('X-Content-Type-Options','nosniff');
      headers.set('Referrer-Policy','no-referrer');
      headers.set('X-Frame-Options','DENY');
      return new Response(res.body,{status:res.status,headers});
    } catch(e) {
      return json({error:e instanceof HttpError?e.message:'Internal error. Retry the operation; no credentials were logged.'},e instanceof HttpError?e.status:500,{'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
    }
  }
  async getConfig() { return await this.state.storage.get('config'); }
  async getKey() {
    let k=await this.state.storage.get('playlistKey');
    if(!k) { k=random(); await this.state.storage.put('playlistKey',k); }
    return k;
  }
  async body(req) {
    assert(req.headers.get('Content-Type')?.split(';')[0]==='application/json',415,'Use application/json');
    let data; try { data=JSON.parse(await limitedText(req,16384)); } catch(e) { if(e instanceof HttpError) throw e; throw new HttpError(400,'Invalid JSON'); }
    assert(data&&typeof data==='object'&&!Array.isArray(data),400,'JSON object required'); return data;
  }
  guardMutation(req,u) {
    if(['GET','HEAD'].includes(req.method)) return;
    assert(req.method==='POST',405,'Method not allowed');
    assert(req.headers.get('X-Nexus-Client')==='dashboard',403,'Missing CSRF protection header');
    const origin=req.headers.get('Origin');
    assert(!origin||origin===u.origin,403,'Cross-origin requests are not allowed');
  }
  async route(req) {
    const u=new URL(req.url), path=u.pathname;
    assert(['GET','HEAD','POST'].includes(req.method),405,'Method not allowed');
    if(path==='/health'&&req.method==='GET') return json({ok:true,service:'nexus-worker'});
    if(path==='/'&&req.method==='GET') return new Response(page,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"}});
    if(['/playlist.m3u','/playlist.php'].includes(path)) {
      assert(['GET','HEAD'].includes(req.method),405,'Method not allowed');
      return this.serial(async()=>{
        await this.playlistAuth(u);
        if(u.searchParams.has('id')) return this.play(req,u,u.searchParams.get('id'));
        return this.playlist(req,u);
      });
    }
    if(path.startsWith('/play/')) {
      assert(['GET','HEAD'].includes(req.method),405,'Method not allowed');
      return this.serial(async()=>{await this.playlistAuth(u);return this.play(req,u,decodeURIComponent(path.slice(6)));});
    }
    if(path==='/proxy') {
      assert(['GET','HEAD'].includes(req.method),405,'Method not allowed');
      const data=await unseal(u.searchParams.get('t'),await this.state.storage.get('playbackSecret'));
      assert(await equal(data.key,await this.getKey()),403,'Playback link revoked');
      const c=await this.getConfig(); assert(c,409,'No portal configured');
      return this.proxy(req,u,data.url,c,data.exp,data.key);
    }
    assert(path.startsWith('/api/'),404,'Not found');
    this.guardMutation(req,u);
    if(path==='/api/state'&&req.method==='GET') {
      const c=await this.getConfig(), key=await this.getKey();
      const count=this.sql.exec('SELECT count(*) AS n FROM channels').one().n;
      const config=c?{url:c.url,mac:c.mac,model:c.model,proxy:c.proxy,...c.extras,profile:c.profile}:null;
      return json({config,count,syncedAt:await this.state.storage.get('syncedAt')||null,job:await this.state.storage.get('job')||null,playlistUrl:u.origin+'/playlist.m3u?key='+key});
    }
    if(path==='/api/channels'&&req.method==='GET') {
      const search=(u.searchParams.get('q')||'').toLowerCase().slice(0,100);
      const rawOffset=Number(u.searchParams.get('offset'));
      const offset=Number.isFinite(rawOffset)?Math.max(0,Math.min(50000,Math.trunc(rawOffset))):0;
      // SQLite limits LIKE patterns to 50 bytes; instr supports longer and literal searches.
      const rows=this.sql.exec("SELECT data FROM channels WHERE instr(lower(json_extract(data, '$.name')), ?) > 0 OR instr(lower(json_extract(data, '$.genre')), ?) > 0 ORDER BY CAST(json_extract(data,'$.number') AS INTEGER),id LIMIT 100 OFFSET ?",search,search,offset).toArray();
      return json({channels:rows.map(r=>{const {cmd,...c}=JSON.parse(r.data);return c;})});
    }
    if(path==='/api/connect'&&req.method==='POST') {
      const data=await this.body(req);
      return this.serial(async()=>{
        const c=await new Portal(portalConfig(data)).connect();
        const old=await this.getConfig();
        await this.state.storage.put('config',c);
        if(!old||old.url!==c.url||old.mac!==c.mac) {
          this.sql.exec('DELETE FROM channels'); await this.state.storage.delete('syncedAt');
        }
        this.sql.exec('DELETE FROM staging'); await this.state.storage.delete('job');
        return json({ok:true,profile:c.profile});
      });
    }
    if(path==='/api/settings'&&req.method==='POST') {
      const d=await this.body(req);
      return this.serial(async()=>{
        const c=await this.getConfig(); assert(c,409,'Connect a portal first');
        c.proxy=d.proxy!==false;
        await this.state.storage.put('config',c);return json({ok:true});
      });
    }
    if(path==='/api/rotate-key'&&req.method==='POST') return this.serial(async()=>{
      await this.state.storage.put('playlistKey',random()); return json({ok:true});
    });
    if(path==='/api/disconnect'&&req.method==='POST') return this.serial(async()=>{
      await this.state.storage.delete(['config','syncedAt','job']);
      await this.state.storage.put('playlistKey',random());
      this.sql.exec('DELETE FROM channels');this.sql.exec('DELETE FROM staging');return json({ok:true});
    });
    if(path==='/api/sync/start'&&req.method==='POST') return this.serial(()=>this.syncStart());
    if(path==='/api/sync/step'&&req.method==='POST') return this.serial(()=>this.syncStep());
    throw new HttpError(404,'Not found');
  }
  async playlistAuth(u) {
    const k=u.searchParams.get('key');assert(k&&await equal(k,await this.getKey()),403,'Invalid or missing playlist key');
  }
  async playlist(req,u) {
    const c=await this.getConfig();assert(c,409,'Connect and sync a portal first');
    const key=await this.getKey();
    const rows=this.sql.exec("SELECT data FROM channels ORDER BY CAST(json_extract(data,'$.number') AS INTEGER),id").toArray();
    assert(rows.length,409,'No channels; sync the portal first');
    const lines=['#EXTM3U'];
    for(const row of rows) {
      const ch=JSON.parse(row.data);
      lines.push(`#EXTINF:-1 tvg-id="${m3uText(ch.id)}" tvg-name="${m3uText(ch.name)}" tvg-logo="${m3uText(ch.logo)}" group-title="${m3uText(ch.genre)}",${m3uText(ch.name)}`,`${u.origin}/play/${encodeURIComponent(ch.id)}?key=${key}`);
    }
    return new Response(req.method==='HEAD'?null:lines.join('\n')+'\n',{headers:{'Content-Type':'audio/x-mpegurl; charset=utf-8','Content-Disposition':'inline; filename="nexus.m3u"','Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}});
  }
  insert(rows,portal,genres,offset=0) {
    assert(rows.length+offset<=50000,502,'Channel limit exceeded (50,000)');
    this.state.storage.transactionSync(()=>{
      rows.forEach((r,i)=>{
        const ch=portal.normalize(r,offset+i,genres);
        this.sql.exec('INSERT OR REPLACE INTO staging VALUES (?,?)',ch.id,JSON.stringify(ch));
      });
    });
  }
  async finish(portal) {
    const count=this.sql.exec('SELECT count(*) AS n FROM staging').one().n;
    assert(count>0,502,'Portal returned no channels. Previous playlist has been retained.');
    this.state.storage.transactionSync(()=>{
      this.sql.exec('DELETE FROM channels');this.sql.exec('INSERT INTO channels SELECT * FROM staging');this.sql.exec('DELETE FROM staging');
    });
    await this.state.storage.put({config:portal.c,syncedAt:new Date().toISOString(),job:{done:true,count}});
    return json({done:true,count});
  }
  async syncStart() {
    const c=await this.getConfig();assert(c,409,'Connect a portal first');
    const p=new Portal(c);await p.ensure();
    const genres=await p.genres();
    let rows=[], expectedTotal=0;
    try {
      const result=await p.authorized('get_all_channels');
      rows=listOf(result);
      expectedTotal=Number(result.js?.total_items??result.total_items)||0;
    } catch(e) { if(e.status===401) throw e; }
    this.sql.exec('DELETE FROM staging');
    // Some portals return only the first page from get_all_channels. Never publish it as a complete list.
    if(rows.length && (!expectedTotal || rows.length>=expectedTotal)) { this.insert(rows,p,genres); return this.finish(p); }
    const job={done:false,page:0,count:0,genres,startedAt:now(),lastSignature:'',expectedTotal};
    await this.state.storage.put({config:p.c,job});return json({done:false,page:0,count:0});
  }
  async syncStep() {
    const job=await this.state.storage.get('job');assert(job,409,'Start a sync first');
    if(job.done) return json({done:true,count:job.count});
    assert(now()-job.startedAt<3600000,409,'Sync expired. Start again.');
    assert(job.page<1000,502,'Pagination safety limit reached. Previous playlist retained.');
    const c=await this.getConfig();assert(c,409,'Portal disconnected');
    const p=new Portal(c);
    const d=await p.authorized('get_ordered_list',{genre:'*',force_ch_link_check:'',fav:'0',sortby:'number',p:String(job.page)});
    const rows=listOf(d);
    const total=Math.max(Number(d.js?.total_items??d.total_items)||0,job.expectedTotal||0);
    job.expectedTotal=total;
    if(!rows.length) {
      assert(!total||job.count>=total,502,'Portal ended pagination early. Previous playlist retained.');
      return this.finish(p);
    }
    const signature=JSON.stringify(rows.map(r=>r.id??r.channel_id??r.cmd));
    // Some portals alias page 0 to page 1; skip that single duplicate only.
    if(signature===job.lastSignature) {
      assert(job.page===1,502,'Portal repeated a page. Previous playlist retained.');
    } else { this.insert(rows,p,job.genres,job.count); job.count=this.sql.exec('SELECT count(*) AS n FROM staging').one().n; }
    job.lastSignature=signature; job.page++;
    if(total&&job.count>=total) return this.finish(p);
    await this.state.storage.put({job,config:p.c});return json({done:false,page:job.page,count:job.count,total:total||null});
  }
  async play(req,u,id) {
    const c=await this.getConfig();assert(c,409,'No portal configured');
    const row=this.sql.exec('SELECT data FROM channels WHERE id=?',id).toArray()[0];assert(row,404,'Channel not found');
    const ch=JSON.parse(row.data),p=new Portal(c);
    const target=await p.resolve(ch.cmd);await this.state.storage.put('config',p.c);
    publicUrl(target);
    if(!c.proxy) return new Response(null,{status:302,headers:{Location:target,'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}});
    const exp=now()+6*3600000;
    // Redirect into a capability URL so the state-mutation queue isn't held by a live stream.
    const token=await seal({url:target,exp,key:await this.getKey()},await this.state.storage.get('playbackSecret'));
    return new Response(null,{status:302,headers:{Location:u.origin+'/proxy?t='+token,'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}});
  }
  async proxy(req,u,target,c,exp,capabilityKey) {
    publicUrl(target);
    const headers={'User-Agent':UA,Accept:'*/*'};
    // Do not send portal bearer credentials to CDN servers.
    if(new URL(target).origin===new URL(c.url).origin) Object.assign(headers,new Portal(c).headers());
    for(const name of ['Range','If-Range']) if(req.headers.has(name)) headers[name]=req.headers.get(name);
    const {response:up,url:finalUrl,redirectUrl}=await safeFetch(target,{allowPublicHosts:true,redirectNumericIp:true,headers,method:req.method});
    // The player, not the Worker, must fetch numeric IP origins. No portal headers are forwarded.
    if(redirectUrl) return new Response(null,{status:302,headers:{Location:redirectUrl,'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}});
    if(!up.ok&&up.status!==416) { await up.body?.cancel(); throw new HttpError(502,'Stream upstream returned HTTP '+up.status); }
    const out=new Headers({'Cache-Control':'no-store','Access-Control-Allow-Origin':'*','Access-Control-Expose-Headers':'Content-Range, Accept-Ranges, Content-Length'});
    for(const h of ['Content-Type','Content-Length','Content-Range','Accept-Ranges','ETag','Last-Modified']) if(up.headers.has(h)) out.set(h,up.headers.get(h));
    const type=up.headers.get('Content-Type')||'';
    // Some servers redirect an .m3u8 URL to binary media. Trust an explicit media type.
    const isHls=up.status!==416&&(/mpegurl/i.test(type)||(!/^(?:video|audio)\//i.test(type)&&/\.m3u8?$/i.test(new URL(finalUrl).pathname)));
    if(isHls&&req.method!=='HEAD') {
      assert(up.status!==206,416,'Byte ranges on HLS manifests are not supported');
      const text=await limitedText(up);
      // Keep the authenticated key: an in-flight response must not acquire a newly rotated key.
      const key=capabilityKey;
      const result=await rewriteHls(text,finalUrl,async href=>{
        publicUrl(href);
        const token=await seal({url:href,exp,key},await this.state.storage.get('playbackSecret'));
        return u.origin+'/proxy?t='+token;
      });
      out.set('Content-Type','application/vnd.apple.mpegurl; charset=utf-8');out.delete('Content-Length');out.delete('Content-Range');out.delete('ETag');out.delete('Last-Modified');
      return new Response(result,{headers:out});
    }
    // fetch transparently decompresses; never forward a compressed Content-Length.
    if(up.headers.has('Content-Encoding')) out.delete('Content-Length');
    return new Response(req.method==='HEAD'?null:up.body,{status:up.status,headers:out});
  }
}
