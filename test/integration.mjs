import test from 'node:test';
import assert from 'node:assert/strict';
import {Miniflare} from 'miniflare';
import {readFileSync} from 'node:fs';
// Full Worker + real SQLite Durable Object, with a synthetic, authorized portal.
// No external IPTV service is contacted by these tests.
test('complete Worker lifecycle and streaming proxy',async t=>{
  let paginated=false, empty=false, partial=false, earlyEnd=false, profileCalls=0;
  const received=[];
  const upstream=async request=>{
    const u=new URL(request.url);received.push({url:u.href,auth:request.headers.get('Authorization'),range:request.headers.get('Range')});
    if(u.hostname==='portal.provider.com') {
      const action=u.searchParams.get('action');
      if(action==='handshake')return Response.json({js:{token:'mock-token'}});
      if(action==='get_profile'){profileCalls++;return Response.json({js:{id:'42',name:'Authorized test account',expire_billing_date:'2027-01-01'}})}
      if(action==='get_genres')return Response.json({js:[{id:'7',title:'News'}]});
      if(action==='get_all_channels')return Response.json({js:{...(partial?{total_items:2}:{}),data:(paginated&&!partial)||empty?[]:[{id:'101',name:'Test News',cmd:'ffmpeg http://localhost/ch/101_',tv_genre_id:'7',number:1}]}});
      if(action==='get_ordered_list') {
        const page=Number(u.searchParams.get('p'));
        return Response.json({js:{...(earlyEnd&&page>0?{}:{total_items:empty?0:2}),data:empty||page>1||(earlyEnd&&page>0)?[]:[{id:String(201+page),name:'Paged '+page,cmd:'ffrt /ch/'+page,tv_genre_id:'7',number:page+1}]}});
      }
      if(action==='create_link')return Response.json({js:{cmd:'ffmpeg https://cdn.provider.com/live/master.m3u8'}});
    }
    if(['cdn.provider.com','media.provider.com','keys.provider.com'].includes(u.hostname)) {
      assert.equal(request.headers.get('Authorization'),null,'portal token must not leak to CDN');
      assert.equal(request.headers.get('Cookie'),null,'MAC cookie must not leak to CDN');
      if(u.hostname==='cdn.provider.com'&&u.pathname.endsWith('master.m3u8'))return new Response(null,{status:302,headers:{Location:'https://media.provider.com/live/master.m3u8'}});
      if(u.pathname.endsWith('master.m3u8'))return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100000\nsub/media.m3u8\n',{headers:{'Content-Type':'application/vnd.apple.mpegurl'}});
      if(u.pathname.endsWith('media.m3u8'))return new Response('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://keys.provider.com/key.bin"\n#EXT-X-MAP:URI="../init.mp4"\n#EXTINF:4,\n../segment.ts\n',{headers:{'Content-Type':'application/vnd.apple.mpegurl'}});
      if(u.pathname.endsWith('key.bin'))return new Response('0123456789abcdef',{headers:{'Content-Type':'application/octet-stream'}});
      if(u.pathname.endsWith('init.mp4'))return new Response('init',{headers:{'Content-Type':'video/mp4'}});
      if(u.pathname.endsWith('segment.ts'))return request.headers.has('Range')?new Response('segm',{status:206,headers:{'Content-Type':'video/mp2t','Content-Range':'bytes 0-3/7','Accept-Ranges':'bytes'}}):new Response('segment',{headers:{'Content-Type':'video/mp2t'}});
    }
    return new Response('Mock not found',{status:404});
  };
  const mf=new Miniflare({workers:[{
    config:{name:'nexus-test',compatibilityDate:'2026-03-01',compatibilityFlags:['nodejs_compat'],
      manifest:{mainModule:'index.js',modules:{'index.js':{type:'esm',contents:readFileSync('.test-build/index.js','utf8')}}},
      env:{NEXUS:{type:'durable-object',worker:'nexus-test',exportName:'NexusStore'}},
      exports:{NexusStore:{type:'durable-object',storage:'sqlite'}}},
    dev:{outboundService:{type:'fetcher',handler:upstream}}
  }]});
  t.after(()=>mf.dispose());
  const origin='https://nexus.provider.com';
  async function request(path,{data,headers={},method}={}) {
    return mf.dispatchFetch(new URL(path,origin),{method:method||(data===undefined?'GET':'POST'),headers:{...(data===undefined?{}:{'Content-Type':'application/json','X-Nexus-Client':'dashboard',Origin:origin}),...headers},body:data===undefined?undefined:JSON.stringify(data),redirect:'manual'});
  }
  async function post(path,data={}) {const r=await request(path,{data});assert.equal(r.status,200,await r.clone().text());return r.json()}
  assert.equal((await request('/health')).status,200);
  const home=await request('/');assert.match(await home.text(),/Your channels, connected/);assert.ok(home.headers.get('content-security-policy'));
  const publicState=await request('/api/state');assert.equal(publicState.status,200);assert.equal(publicState.headers.get('set-cookie'),null);assert.ok((await publicState.json()).playlistUrl);
  assert.equal((await request('/playlist.m3u')).status,403);
  assert.equal((await request('/api/connect',{data:{},headers:{Origin:'https://evil.com'}})).status,403);
  assert.equal((await request('/api/connect',{data:{},headers:{'X-Nexus-Client':''}})).status,403);
  assert.equal((await request('/api/login',{data:{}})).status,404);
  assert.equal((await request('/api/logout',{data:{}})).status,404);
  await post('/api/connect',{url:'https://portal.provider.com/c/',mac:'00:1A:79:01:02:03'});
  assert.equal(profileCalls,1);
  assert.deepEqual(await post('/api/sync/start'),{done:true,count:1});
  const stateResponse=await request('/api/state');assert.equal(stateResponse.headers.get('set-cookie'),null);const state=await stateResponse.json();assert.equal(state.count,1);assert.equal(state.config.token,undefined);
  const playlist=await request(state.playlistUrl);assert.equal(playlist.status,200);const text=await playlist.text();assert.match(text,/#EXTINF:-1/);assert.match(text,/group-title="News"/);assert.ok(!text.includes('localhost'));
  const playUrl=text.trim().split('\n').at(-1);const resolved=await request(playUrl);assert.equal(resolved.status,302);const capability=resolved.headers.get('location');assert.ok(!capability.includes('cdn.provider.com'));
  const master=await request(capability);assert.equal(master.status,200);const masterText=await master.text();assert.ok(!masterText.includes('cdn.provider.com'));const nestedUrl=masterText.trim().split('\n').at(-1);
  const nested=await request(nestedUrl);assert.equal(nested.status,200);const nestedText=await nested.text();const keyUrl=nestedText.match(/URI="([^"]+)"/)[1];assert.equal(await (await request(keyUrl)).text(),'0123456789abcdef');
  const segmentUrl=nestedText.trim().split('\n').at(-1);const segment=await request(segmentUrl,{headers:{Range:'bytes=0-3'}});assert.equal(segment.status,206);assert.equal(segment.headers.get('content-range'),'bytes 0-3/7');assert.equal(await segment.text(),'segm');
  const head=await request(segmentUrl,{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
  // Old playlist remains available while a new paginated sync is in progress.
  paginated=true;assert.equal((await post('/api/sync/start')).done,false);assert.equal((await post('/api/sync/step')).count,1);assert.equal((await (await request('/api/state')).json()).count,1);assert.deepEqual(await post('/api/sync/step'),{done:true,count:2});
  // A partial get_all_channels response must fall back to pagination, retaining the old library.
  partial=true;assert.equal((await post('/api/sync/start')).done,false);assert.equal((await (await request('/api/state')).json()).count,2);
  assert.equal((await post('/api/sync/step')).count,1);assert.deepEqual(await post('/api/sync/step'),{done:true,count:2});
  // Even if the last page omits total_items, do not publish an incomplete library.
  earlyEnd=true;await post('/api/sync/start');await post('/api/sync/step');
  const truncated=await request('/api/sync/step',{data:{}});assert.equal(truncated.status,502);assert.equal((await (await request('/api/state')).json()).count,2);
  earlyEnd=false;partial=false;empty=true;await post('/api/sync/start');const failed=await request('/api/sync/step',{data:{}});assert.equal(failed.status,502);assert.equal((await (await request('/api/state')).json()).count,2);
  // Direct mode resolves create_link but does not relay media bytes.
  await post('/api/settings',{proxy:false});const next=await (await request('/api/state')).json();const directPlaylist=await (await request(next.playlistUrl)).text();const direct=await request(directPlaylist.trim().split('\n').at(-1));assert.equal(direct.status,302);assert.equal(direct.headers.get('location'),'https://cdn.provider.com/live/master.m3u8');
  await post('/api/rotate-key');assert.equal((await request(state.playlistUrl)).status,403);assert.equal((await request(capability)).status,403);
  await post('/api/disconnect');assert.equal((await (await request('/api/state')).json()).count,0);
  assert.equal((await request('/api/state')).status,200);
  assert.ok(received.some(r=>r.range==='bytes=0-3'));
  assert.ok(received.some(r=>new URL(r.url).hostname==='media.provider.com'));
  assert.ok(received.some(r=>new URL(r.url).hostname==='keys.provider.com'));
});

test('existing playback secret is migrated for active links', async t=>{
  const secret='existing-playback-secret-at-least-32-characters';
  const mf=new Miniflare({workers:[{
    config:{name:'nexus-migration-test',compatibilityDate:'2026-03-01',compatibilityFlags:['nodejs_compat'],
      manifest:{mainModule:'index.js',modules:{'index.js':{type:'esm',contents:readFileSync('.test-build/index.js','utf8')}}},
      env:{APP_SECRET:{type:'text',value:secret},NEXUS:{type:'durable-object',worker:'nexus-migration-test',exportName:'NexusStore'}},
      exports:{NexusStore:{type:'durable-object',storage:'sqlite'}}}
  }]});
  t.after(()=>mf.dispose());
  const {seal}=await import('../src/security.js');
  const state=await (await mf.dispatchFetch('https://nexus.provider.com/api/state')).json();
  const key=new URL(state.playlistUrl).searchParams.get('key');
  const token=await seal({url:'https://cdn.provider.com/a',exp:Date.now()+60000,key},secret);
  const response=await mf.dispatchFetch('https://nexus.provider.com/proxy?t='+encodeURIComponent(token));
  // A 409 means the legacy token decrypted and authenticated, but no portal is configured.
  assert.equal(response.status,409,await response.text());
});
