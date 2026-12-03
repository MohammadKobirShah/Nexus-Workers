import test from 'node:test';
import assert from 'node:assert/strict';
import {publicUrl,allowedUrl,seal,unseal,equal,rewriteHls,safeFetch,limitedText,m3uText} from '../src/security.js';
import {Portal,portalConfig,listOf} from '../src/portal.js';
const secret='a-very-long-test-secret-for-capabilities';
test('public host validation rejects local, reserved, alternate IP and non-HTTP forms',()=>{
  for(const value of ['http://localhost','http://127.1','http://2130706433','http://0x7f000001','http://10.0.0.1','http://169.254.169.254','http://[::1]','http://[::ffff:127.0.0.1]','file:///etc/passwd','https://user:pass@provider.com','http://portal.internal','https://provider.com.','http://100.64.0.1','http://198.18.0.1']) assert.throws(()=>publicUrl(value),value);
  assert.equal(publicUrl('https://portal.provider.com/c/').host,'portal.provider.com');
});
test('exact host and port allowlist prevents suffix confusion',()=>{
  assert.equal(allowedUrl('http://cdn.provider.com:8080/a',['cdn.provider.com:8080']).port,'8080');
  for(const value of ['http://cdn.provider.com/a','http://cdn.provider.com.evil.com/a','http://cdn.provider.com:9090/a']) assert.throws(()=>allowedUrl(value,['cdn.provider.com:8080']));
});
test('proxy handoff redirects public numeric IPs without fetching them',async()=>{
  const numeric='http://203.0.113.7/live.m3u8?token=example';
  let calls=0;
  const initial=await safeFetch(numeric,{allowPublicHosts:true,redirectNumericIp:true,fetcher:async()=>{calls++;throw Error('must not fetch numeric IP')}});
  assert.equal(initial.redirectUrl,numeric);assert.equal(calls,0);
  const redirected=await safeFetch('https://cdn.provider.com/live',{allowPublicHosts:true,redirectNumericIp:true,fetcher:async()=>{
    calls++;return new Response(null,{status:302,headers:{Location:numeric}});
  }});
  assert.equal(redirected.redirectUrl,numeric);assert.equal(calls,1);
  await assert.rejects(()=>safeFetch('http://127.0.0.1/secret',{allowPublicHosts:true,redirectNumericIp:true}),/Private/);
  await assert.rejects(()=>safeFetch('https://cdn.provider.com/live',{allowPublicHosts:true,redirectNumericIp:true,fetcher:async()=>new Response(null,{status:302,headers:{Location:'http://10.0.0.1/secret'}})}),/Private/);
});
test('encrypted capabilities round trip; expiry, tampering and wrong secrets fail',async()=>{
  const data={url:'https://cdn.provider.com/live.m3u8',exp:Date.now()+10000,key:'test'};
  const token=await seal(data,secret); assert.deepEqual(await unseal(token,secret),data);assert.ok(!token.includes('provider'));
  await assert.rejects(()=>unseal(token,secret+'x'));await assert.rejects(()=>unseal(token.slice(0,25)+'x'+token.slice(26),secret));
  await assert.rejects(()=>unseal(null,secret));await assert.rejects(()=>unseal('x',secret));
  await assert.rejects(()=>seal({...data,exp:0},secret).then(v=>unseal(v,secret)),/expired/);
  assert.equal(await equal('a','a'),true);assert.equal(await equal('a','b'),false);
});
test('HLS rewrites variants, segments, keys, maps, LL-HLS and protocol-relative URLs',async()=>{
  const text='#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI="audio/main.m3u8"\n#EXT-X-KEY:METHOD=AES-128,URI="../keys/a.key"\n#EXT-X-MAP:URI="init.mp4"\n#EXT-X-PART:DURATION=0.1,URI="part.mp4"\n#EXT-X-PRELOAD-HINT:TYPE=PART,URI="next.mp4"\n#EXTINF:4,\n../seg/a.ts?q=1\n//cdn.provider.com/b.m3u8\n';
  const seen=[];const out=await rewriteHls(text,'https://cdn.provider.com/live/sub/index.m3u8',async u=>{seen.push(u);return '/wrapped/'+seen.length});
  assert.equal(seen.length,7);assert.equal(seen[1],'https://cdn.provider.com/live/keys/a.key');assert.equal(seen[5],'https://cdn.provider.com/live/seg/a.ts?q=1');assert.ok(out.includes('URI="/wrapped/4"'));assert.ok(!out.includes('cdn.provider.com'));
});
test('upstream redirects validate every hop and strip credentials across origins',async()=>{
  const calls=[];const fetcher=async(u,opts)=>{calls.push({u,headers:new Headers(opts.headers)});return calls.length===1?new Response(null,{status:302,headers:{Location:'https://cdn.provider.com/seg.ts'}}):new Response('segment')};
  const got=await safeFetch('https://portal.provider.com/live',{hosts:['portal.provider.com','cdn.provider.com'],headers:{Authorization:'Bearer secret',Cookie:'mac=secret',Range:'bytes=0-3'},fetcher});
  assert.equal(await got.response.text(),'segment');assert.equal(calls[1].headers.get('Authorization'),null);assert.equal(calls[1].headers.get('Cookie'),null);assert.equal(calls[1].headers.get('Range'),'bytes=0-3');
  await assert.rejects(()=>safeFetch('https://portal.provider.com/live',{hosts:['portal.provider.com'],fetcher:async()=>new Response(null,{status:302,headers:{Location:'https://cdn.provider.com/secret'}})}),/unapproved host/);
  await assert.rejects(()=>safeFetch('https://portal.provider.com/live',{hosts:['portal.provider.com'],fetcher:async()=>new Response(null,{status:302,headers:{Location:'http://127.0.0.1/secret'}})}));
  await assert.rejects(()=>safeFetch('https://portal.provider.com/live',{allowPublicHosts:true,fetcher:async()=>new Response(null,{status:302,headers:{Location:'http://127.0.0.1/secret'}})}));
});
test('bounded body reader rejects oversized input',async()=>{
  assert.equal(await limitedText(new Response('hello'),5),'hello');await assert.rejects(()=>limitedText(new Response('hello'),4),/too large/);
});
test('playlist fields cannot inject lines or attributes',()=>{assert.equal(m3uText('a"\nb\r#EXTINF:evil'),'a  b #EXTINF:evil')});
test('configuration understands /c/, custom subpaths and explicit APIs',()=>{
  const c=portalConfig({url:'https://portal.provider.com/stalker_portal/c/',mac:'00:1a:79:01:02:03',proxy:false});
  assert.equal(c.endpoints[0],'https://portal.provider.com/stalker_portal/server/load.php');assert.equal(c.mac,'00:1A:79:01:02:03');assert.equal(c.proxy,false);
  assert.deepEqual(portalConfig({...c,url:'https://portal.provider.com/custom/portal.php'}).endpoints,['https://portal.provider.com/custom/portal.php']);
});
test('portal response list normalization handles common wrappers',()=>{
  const row={id:'1',name:'News',cmd:'ffrt test'};
  for(const value of [{js:{data:[row]}},{js:[row]},{data:[row]},{js:{one:row}}]) assert.deepEqual(listOf(value),[row]);
});
test('portal handshake initializes profile and create_link resolves localhost placeholders',async()=>{
  const calls=[]; const c=portalConfig({url:'https://portal.provider.com/c/',mac:'00:1A:79:01:02:03'});
  const mock=async value=>{const u=new URL(value),action=u.searchParams.get('action');calls.push(action);return Response.json({js:action==='handshake'?{token:'portal-token'}:action==='get_profile'?{id:'account-1',name:'Test',password:'do-not-return'}:{cmd:'ffmpeg https://cdn.provider.com/live.m3u8'}})};
  const p=new Portal(c,mock);await p.connect();assert.deepEqual(calls,['handshake','get_profile']);assert.equal(p.c.profile.password,undefined);
  assert.equal(await p.resolve('ffmpeg http://localhost/ch/1_'),'https://cdn.provider.com/live.m3u8');assert.equal(calls.at(-1),'create_link');
});
