import {HttpError,assert,random,equal,seal,unseal,allowedUrl,safeFetch,limitedText,rewriteHls,m3uText} from './security.js';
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
    this.sql.exec('CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL)');
    state.blockConcurrencyWhile(async()=>{
      if(!await state.storage.get('playlistKey')) await state.storage.put('playlistKey',random());
    });
  }
  serial(fn) {
    const p=this.tail.then(fn,fn); this.tail=p.catch(()=>{}); return p;
  }
  async fetch(request) {
    try {
      const res=await this.route(request);
      const headers=new Headers(res.headers);
      const requestUrl=new URL(request.url);
      if(requestUrl.pathname.startsWith('/api/')&&!['/api/login','/api/logout'].includes(requestUrl.pathname)&&res.status<400) {
        const session=this.session(request);
        if(session) headers.set('Set-Cookie',this.cookie(session,requestUrl));
      }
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
  session(req) {
    const id=(req.headers.get('Cookie')||'').match(/(?:^|;\s*)nexus_session=([\w-]+)/)?.[1];
    if(!id) return null;
    const row=this.sql.exec('SELECT expires FROM sessions WHERE id=?',id).toArray()[0];
    if(!row||row.expires<now()) return null;
    this.sql.exec('UPDATE sessions SET expires=? WHERE id=?',now()+300000,id);
    return id;
  }
  cookie(id,u) { return `nexus_session=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${id?300:0}${u.protocol==='https:'?'; Secure':''}`; }
  async route(req) {
    const u=new URL(req.url), path=u.pathname;
    assert(['GET','HEAD','POST'].includes(req.method),405,'Method not allowed');
    if(path==='/health'&&req.method==='GET') return json({ok:true,service:'nexus-worker'});
    if(path==='/'&&req.method==='GET') return new Response(page,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"}});
    assert(this.env.ADMIN_PASSWORD?.length>=12&&this.env.APP_SECRET?.length>=32,503,'Set ADMIN_PASSWORD (12+ characters) and APP_SECRET (32+ characters) Worker secrets first');
    if(['/playlist.m3u','/playlist.php'].includes(path)) {
      assert(['GET','HEAD'].includes(req.method),405,'Method not allowed');
      await this.playlistAuth(u);
      if(u.searchParams.has('id')) return this.serial(()=>this.play(req,u,u.searchParams.get('id')));
      return this.playlist(req,u);
    }
    if(path.startsWith('/play/')) {
      assert(['GET','HEAD'].includes(req.method),405,'Method not allowed'); await this.playlistAuth(u);
      return this.serial(()=>this.play(req,u,decodeURIComponent(path.slice(6))));
    }
    if(path==='/proxy') {
      assert(['GET','HEAD'].includes(req.method),405,'Method not allowed');
      const data=await unseal(u.searchParams.get('t'),this.env.APP_SECRET);
      assert(await equal(data.key,await this.getKey()),403,'Playback link revoked');
      const c=await this.getConfig(); assert(c,409,'No portal configured');
      return this.proxy(req,u,data.url,c,data.exp);
    }
    assert(path.startsWith('/api/'),404,'Not found');
    this.guardMutation(req,u);
    if(path==='/api/login'&&req.method==='POST') return this.login(req,u);
    const session=this.session(req); assert(session,401,'Sign in required (sessions expire after 5 minutes idle)');
    if(path==='/api/logout'&&req.method==='POST') {
      this.sql.exec('DELETE FROM sessions WHERE id=?',session); return json({ok:true},200,{'Set-Cookie':this.cookie('',u)});
    }
    if(path==='/api/state'&&req.method==='GET') {
      const c=await this.getConfig(), key=await this.getKey();
      const count=this.sql.exec('SELECT count(*) AS n FROM channels').one().n;
      const config=c?{url:c.url,mac:c.mac,model:c.model,proxy:c.proxy,streamHosts:c.hosts.filter(h=>h!==new URL(c.url).host).join(', '),...c.extras,profile:c.profile}:null;
      return json({config,count,syncedAt:await this.state.storage.get('syncedAt')||null,job:await this.state.storage.get('job')||null,playlistUrl:u.origin+'/playlist.m3u?key='+key});
    }
    if(path==='/api/channels'&&req.method==='GET') {
      const search=(u.searchParams.get('q')||'').toLowerCase().slice(0,100);
      const offset=Math.max(0,Math.min(50000,Number(u.searchParams.get('offset'))||0));
      const rows=this.sql.exec("SELECT data FROM channels WHERE lower(json_extract(data, '$.name')) LIKE ? OR lower(json_extract(data, '$.genre')) LIKE ? ORDER BY CAST(json_extract(data,'$.number') AS INTEGER),id LIMIT 100 OFFSET ?",'%'+search+'%','%'+search+'%',offset).toArray();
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
        const checked=portalConfig({...c,...c.extras,streamHosts:d.streamHosts,proxy:d.proxy});
        c.hosts=checked.hosts;c.proxy=checked.proxy;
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
  async login(req,u) {
    const d=await this.body(req);
    const ip=req.headers.get('CF-Connecting-IP')||'local';
    this.sql.exec('DELETE FROM sessions WHERE expires<?',now());
    this.sql.exec('DELETE FROM attempts WHERE expires<?',now());
    const rate=this.sql.exec('SELECT count FROM attempts WHERE id=?',ip).toArray()[0];
    assert(!rate||rate.count<5,429,'Too many login attempts. Try again in 15 minutes.');
    // Increment synchronously before awaiting password comparison so concurrent attempts count.
    this.sql.exec('INSERT INTO attempts VALUES (?,1,?) ON CONFLICT(id) DO UPDATE SET count=count+1',ip,now()+900000);
    assert(await equal(d.username,this.env.ADMIN_USER||'admin')&&await equal(d.password,this.env.ADMIN_PASSWORD),401,'Incorrect username or password');
    this.sql.exec('DELETE FROM attempts WHERE id=?',ip);
    const id=random();this.sql.exec('INSERT INTO sessions VALUES (?,?)',id,now()+300000);
    return json({ok:true},200,{'Set-Cookie':this.cookie(id,u)});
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
    let rows=[];
    try { rows=listOf(await p.authorized('get_all_channels')); } catch(e) { if(e.status===401) throw e; }
    this.sql.exec('DELETE FROM staging');
    if(rows.length) { this.insert(rows,p,genres); return this.finish(p); }
    const job={done:false,page:0,count:0,genres,startedAt:now(),lastSignature:''};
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
    const total=Number(d.js?.total_items??d.total_items)||0;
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
    allowedUrl(target,c.hosts);
    if(!c.proxy) return new Response(null,{status:302,headers:{Location:target,'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}});
    const exp=now()+6*3600000;
    // Redirect into a capability URL so the state-mutation queue isn't held by a live stream.
    const token=await seal({url:target,exp,key:await this.getKey()},this.env.APP_SECRET);
    return new Response(null,{status:302,headers:{Location:u.origin+'/proxy?t='+token,'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}});
  }
  async proxy(req,u,target,c,exp) {
    allowedUrl(target,c.hosts);
    const headers={'User-Agent':UA,Accept:'*/*'};
    // Do not send portal bearer credentials to CDN servers.
    if(new URL(target).origin===new URL(c.url).origin) Object.assign(headers,new Portal(c).headers());
    for(const name of ['Range','If-Range']) if(req.headers.has(name)) headers[name]=req.headers.get(name);
    const {response:up,url:finalUrl}=await safeFetch(target,{hosts:c.hosts,headers,method:req.method});
    if(!up.ok&&up.status!==416) { await up.body?.cancel(); throw new HttpError(502,'Stream upstream returned HTTP '+up.status); }
    const out=new Headers({'Cache-Control':'no-store','Access-Control-Allow-Origin':'*','Access-Control-Expose-Headers':'Content-Range, Accept-Ranges, Content-Length'});
    for(const h of ['Content-Type','Content-Length','Content-Range','Accept-Ranges','ETag','Last-Modified']) if(up.headers.has(h)) out.set(h,up.headers.get(h));
    const isHls=/mpegurl/i.test(up.headers.get('Content-Type')||'')||/\.m3u8?$/i.test(new URL(finalUrl).pathname);
    if(isHls&&req.method!=='HEAD') {
      assert(up.status!==206,416,'Byte ranges on HLS manifests are not supported');
      const text=await limitedText(up);
      const key=await this.getKey();
      const result=await rewriteHls(text,finalUrl,async href=>{
        allowedUrl(href,c.hosts);
        const token=await seal({url:href,exp,key},this.env.APP_SECRET);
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
