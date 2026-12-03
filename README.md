# Nexus — Cloudflare Workers সংস্করণ

মূল PHP প্রকল্প [lazyop/Nexus-Stalker2M3u8](https://github.com/lazyop/Nexus-Stalker2M3u8)-এর কার্যপ্রবাহ অনুসরণ করে JavaScript-এ তৈরি Cloudflare Workers পোর্ট। PHP, Apache, `.htaccess`, আলাদা সার্ভার বা KV namespace প্রয়োজন নেই। একটি **SQLite-backed Durable Object** কনফিগারেশন ও চ্যানেল সংরক্ষণ করে।

**এটি সোর্স-কোড প্যাকেজ; আপনার Cloudflare অ্যাকাউন্টে এখনো deploy করা হয়নি।** শুধুমাত্র নিজের বৈধ সাবস্ক্রিপশন ও অনুমোদিত পোর্টাল/ডিভাইসের সঙ্গে ব্যবহার করুন। এটি সাবস্ক্রিপশন, DRM বা পোর্টালের অনুমতি অতিক্রম করার ব্যবস্থা নয়।

## কী আছে

- মোবাইল-উপযোগী পাবলিক ড্যাশবোর্ড; কোনো লগইন বা Worker secret সেট করার প্রয়োজন নেই।
- Portal handshake → profile initialization → token verification/refresh।
- MAC, model, serial, device IDs ও signature দেওয়ার সুবিধা।
- `get_all_channels` এবং প্রয়োজন হলে ধাপে ধাপে paginated sync; অসমাপ্ত sync resume করা যায়।
- চ্যানেলের নাম/ক্যাটাগরি দিয়ে খোঁজা, ১০০টি করে তালিকা দেখা।
- ব্যক্তিগত M3U URL, ডাউনলোড এবং key rotation।
- Direct redirect অথবা streaming proxy মোড।
- HLS variant/media playlist, segment এবং `URI="..."`-যুক্ত key/map ইত্যাদির URL rewriting।
- Binary stream সরাসরি pipe করা হয়; সমর্থিত upstream-এর জন্য `Range`, `Content-Range`, `206` ও `HEAD`।
- মূল প্রকল্পের XOR-এর পরিবর্তে AES-GCM encrypted, authenticated playback capability।
- stream-এর public URL ও redirect validation, portal API-তে host restriction এবং CSRF header।

ড্যাশবোর্ডের বোতাম ও লেবেল ইংরেজিতে; এই নির্দেশনাটি বাংলায় লেখা।

## ১. যা লাগবে

- **Node.js 22.12.0 বা নতুন** এবং npm।
- Cloudflare অ্যাকাউন্টে Workers ও SQLite Durable Objects ব্যবহারের সুযোগ।
- আপনার অনুমোদিত Stalker/Ministra পোর্টাল URL এবং নিবন্ধিত ডিভাইসের MAC/অন্যান্য প্রয়োজনীয় তথ্য।

Cloudflare-এর আপনার plan, quota, বিলিং ও media delivery-সংক্রান্ত শর্ত আগে পরীক্ষা করুন। এই প্রকল্প সব ধরনের streaming ট্রাফিক বিনামূল্যে চালানোর নিশ্চয়তা দেয় না।

## ২. Cloudflare-এ deploy

রিপোজিটরির মূল ফোল্ডারে টার্মিনাল চালান:

```bash
npm ci
npx wrangler login
npm run deploy
```

`wrangler.jsonc`-এ Worker-এর নাম `nexus-stalker-worker`। চাইলে **প্রথম deploy-এর আগে** নাম বদলান। Durable Object binding ও প্রথম migration ইতোমধ্যে দেওয়া আছে; আলাদা database ID বসাতে হবে না।

**সতর্কতা: এই ড্যাশবোর্ড এবং API পাবলিক।** Worker URL জানতে পারলে যে কেউ portal/device তথ্য ও playlist URL দেখতে, portal পরিবর্তন বা disconnect করতে এবং key rotate করতে পারে। CSRF header বা playlist key ড্যাশবোর্ডকে access control দেয় না। সংবেদনশীল account দিয়ে এই public deployment ব্যবহার করবেন না।

কোনো `ADMIN_USER`, `ADMIN_PASSWORD` বা `APP_SECRET` variable সেট করার প্রয়োজন নেই। Playback encryption key Durable Object storage-এ স্বয়ংক্রিয়ভাবে তৈরি হয়। আপগ্রেডের সময় আগের বৈধ `APP_SECRET` থাকলে প্রথমবার সেটি storage-এ সংরক্ষিত হবে, যাতে পুরোনো playback link কাজ করতে থাকে; এরপর variable প্রয়োজন নেই।

Deploy কমান্ডে দেখানো HTTPS URL খুলুন। পরবর্তীতে কোড আপডেটের জন্য `npm run deploy` যথেষ্ট। বিদ্যমান Durable Object binding/name/migration না বুঝে পরিবর্তন করবেন না; তাতে আগের ডেটা অপ্রাপ্য হতে পারে।

## ৩. পোর্টাল চালু করা

1. Portal URL দিন, যেমন `https://portal.your-provider.com/c/`। `/stalker_portal/c/`, `/server/load.php`, `/portal.php` বা custom subpath-ও গ্রহণ করা হয়।
2. আপনার বৈধ অ্যাকাউন্টে নিবন্ধিত MAC দিন। প্রয়োজন হলে provider-এর দেওয়া serial, device IDs ও signature দিন। অনুমোদিত ডিভাইস সীমা প্রযোজ্য।
3. **Connect & verify** চাপুন। সফল profile ছাড়া নতুন কনফিগারেশন সংরক্ষণ হয় না।
4. **Sync channels** চাপুন। সম্পূর্ণ তালিকা সরাসরি না পেলে ড্যাশবোর্ড প্রতি request-এ একটি page আনে। ব্রাউজার বন্ধ করলে বা request ব্যর্থ হলে পরে ড্যাশবোর্ডে ফিরে **Resume sync** করা যায়। এক ঘণ্টা পর sync job-এর মেয়াদ শেষ হয়; তখন নতুন sync শুরু করুন।
5. **Copy URL** দিয়ে playlist URL নিয়ে VLC/TiviMate/অন্য player-এ ব্যবহার করুন।

একবারে একটি sync পরিচালনা করুন। একাধিক browser tab থেকে একই sync চালাবেন না। Sync-এর সময় আগের playlist চালু থাকে; সফল হলে staging তালিকা atomically বর্তমান তালিকার জায়গা নেয়। খালি/ব্যর্থ sync আগের চ্যানেল মুছে দেয় না। পোর্টাল URL বা MAC পরিবর্তন করলে আগের তালিকা পরিষ্কার হয়।

### Stream ও CDN host

Stream, redirect, HLS playlist, segment ও key-এর জন্য public HTTP/HTTPS hostname বা port আলাদাভাবে যোগ করতে হয় না। **Save stream settings** দিয়ে proxy মোড বদলানো যায়। Portal API-এর redirect এখনও মূল portal host-এ সীমিত।

**নিরাপত্তা ঝুঁকি:** public dashboard দিয়ে অন্য কেউ portal পরিবর্তন করে Worker-কে তাদের বেছে নেওয়া public destination-এ request পাঠাতে পারে। URL validation সরাসরি private/local IP ও কিছু সংরক্ষিত hostname আটকায়, কিন্তু DNS rebinding আটকায় না। শুধু বিশ্বাসযোগ্য পরিবেশে ব্যবহার করুন এবং প্রয়োজনে dashboard/API-তে বাহ্যিক access control দিন।

### Direct বনাম proxy

- **Proxy চালু:** Worker-এর encrypted URL দিয়ে HLS ও binary media আনা হয়। Portal bearer token/MAC cookie শুধু পোর্টালের একই origin-এ পাঠানো হয়, CDN-এ নয়।
- **Proxy বন্ধ:** `create_link` দিয়ে URL resolve করে player-কে `302` redirect দেওয়া হয়। Player সরাসরি provider-এর stream নেয়; provider URL player দেখতে পারে।

Cloudflare Workers সরাসরি numeric IP address-এ `fetch()` করতে পারে না। Proxy mode-এ stream বা তার redirect/HLS resource public numeric IP হলে Worker সেটি player-এ redirect করে; video সরাসরি provider থেকে আসে। এ ক্ষেত্রে provider URL ও IP player-এর কাছে দৃশ্যমান হয় এবং Worker-এর portal headers পাঠানো হয় না। Player redirect সমর্থন না করলে, HTTP/HTTPS সীমাবদ্ধতা থাকলে, বা provider নির্দিষ্ট IP/header প্রয়োজন করলে playback নাও চলতে পারে।

Provider যদি IP binding, নির্দিষ্ট network, concurrent connection limit বা Cloudflare IP block ব্যবহার করে, এই পোর্টে প্লেব্যাক নাও চলতে পারে। Provider-এর অনুমোদিত ব্যবহারের নিয়ম মেনে চলুন।

## ৪. নিজের কম্পিউটারে চালানো

```bash
npm ci
npm run dev
```

Wrangler-এর দেখানো স্থানীয় URL খুলুন। Development data `.wrangler/`-এ থাকে এবং production থেকে আলাদা। Development server `0.0.0.0`-এ bind করে; বিশ্বাসযোগ্য network-এ চালান, production হিসেবে প্রকাশ করবেন না।

## ৫. পরীক্ষা ও build

```bash
npm run check
npm test
npm run test:integration
npm run bundle
```

- `npm test`: unit tests—URL validation, encrypted token, HLS rewriting, redirect credential stripping, playlist escaping, portal response normalization ইত্যাদি।
- `npm run test:integration`: আসল Worker runtime ও SQLite Durable Object-এর সঙ্গে একটি mock portal দিয়ে পূর্ণ lifecycle পরীক্ষা। এতে public access/CSRF, connect, sync, M3U, nested HLS, key fetch, byte-range segment, HEAD, paginated sync, failed-sync preservation, direct mode, এবং key revocation পরীক্ষা হয়। কোনো বাস্তব IPTV service-এ request যায় না।
- `npm run bundle`: deploy না করে `.test-build/index.js` তৈরি করে। এটি build যাচাইয়ের জন্য; নিয়মিত deploy-এ `src/index.js` এবং `wrangler.jsonc` ব্যবহার করুন।

কোড তৈরি করার সময় unit ও mock integration পরীক্ষাগুলো পাস করেছে। **কোনো আসল provider-এর account বা live playback পরীক্ষা করা হয়নি।** আপনার পোর্টালের API variant ভিন্ন হলে সামঞ্জস্যের পরিবর্তন প্রয়োজন হতে পারে।

## ৬. API সংক্ষেপ

| Method | Path | কাজ |
| --- | --- | --- |
| GET | `/health` | সার্ভিসের health; portal connectivity পরীক্ষা নয় |
| GET | `/api/state` | sanitized configuration, count, playlist URL |
| POST | `/api/connect` | `{url,mac,model,proxy,sn,device_id,device_id2,signature}` |
| POST | `/api/settings` | `{proxy}` পরিবর্তন |
| POST | `/api/sync/start` | নতুন sync |
| POST | `/api/sync/step` | পরবর্তী page; `done:true` হওয়া পর্যন্ত |
| GET | `/api/channels?q=News&offset=0` | ১০০টি করে চ্যানেল |
| POST | `/api/rotate-key` | পুরোনো playlist ও capability revoke |
| POST | `/api/disconnect` | পোর্টাল/চ্যানেল মুছে key rotate |
| GET/HEAD | `/playlist.m3u?key=...` | ব্যক্তিগত M3U |
| GET/HEAD | `/playlist.php?key=...` | M3U-এর alias; পুরোনো XOR URL compatible নয় |
| GET/HEAD | `/play/CHANNEL_ID?key=...` | Channel resolve ও redirect |
| GET/HEAD | `/proxy?t=...` | Worker-সৃষ্ট encrypted capability দিয়ে media |

সব API mutation-এ `Content-Type: application/json` এবং `X-Nexus-Client: dashboard` লাগবে। Browser-এর `Origin` থাকলে সেটি Worker origin-এর সঙ্গে মিলতে হবে। সব dashboard API public; এই header ও Origin পরীক্ষা authentication নয়।

## ৭. নিরাপত্তা ও সীমাবদ্ধতা

- **ড্যাশবোর্ড public:** যে কেউ API থেকে playlist URL ও portal/device তথ্য দেখতে, settings বদলাতে বা portal disconnect করতে পারে। Playlist key rotate করলেও dashboard public থাকায় নতুন URL গোপন থাকে না।
- Child playback capability ছয় ঘণ্টা মেয়াদি। দীর্ঘ live session-এ মেয়াদ শেষ হলে channel পুনরায় খুলুন; নতুন capability তৈরি হবে। Key rotation ভবিষ্যৎ request আটকায়, ইতোমধ্যে চলমান binary response তাৎক্ষণিক বিচ্ছিন্ন করে না।
- Playback encryption key Durable Object storage-এ রাখা হয়। **Rotate key** পুরোনো playlist ও playback capability বাতিল করে; storage reset করলে পুরোনো capability-ও কাজ করবে না।
- TLS certificate যাচাই বন্ধ করা হয়নি। Invalid/self-signed certificate-যুক্ত upstream-এর সঙ্গে কাজ নাও করতে পারে।
- সব public stream/CDN host অনুমোদিত। Private/local IP ও কিছু reserved hostname সরাসরি আটকানো হয়, IPv6 address সমর্থিত নয়। এটি DNS pinning বা পূর্ণ DNS-rebinding প্রতিরোধ নয়; public dashboard দিয়ে অন্য কেউ Worker-এর destination পরিবর্তন করতে পারে।
- Durable Object storage-এ portal config ও token থাকে; Cloudflare account access সুরক্ষিত রাখুন। Dashboard API token বা portal password প্রকাশ করে না। Public playlist-এ provider-এর logo URL থাকতে পারে।
- এই সংস্করণ public, single-portal এবং ছোট ব্যক্তিগত deployment-এর জন্য। সমস্ত storage/proxy request একই Durable Object দিয়ে যায়; বড় public relay হিসেবে scale-test করা হয়নি। Account quotas, CPU, storage এবং request limits প্রযোজ্য।
- Channels সর্বোচ্চ ৫০,০০০; pagination safety limit ১,০০০ page। Portal JSON body সর্বোচ্চ ১৬ MiB, HLS manifest ২ MiB, admin JSON ১৬ KiB। বড় তালিকার parsing বা প্রচুর HLS URL encryption plan-এর CPU/memory সীমায় পড়তে পারে।
- Upstream response headers-এর জন্য ২০ সেকেন্ড timeout; buffered JSON/manifest body-এর জন্য ৩০ সেকেন্ড। Binary stream body সম্পূর্ণ buffer করা হয় না।
- HLS variable substitution (`EXT-X-DEFINE`), custom client query forwarding, পূর্ণ low-latency HLS negotiation, DASH, RTMP/RTSP, transcoding, EPG generation, VOD catalogue, background cron sync এবং DRM license processing বাস্তবায়িত নয়। `URI="..."` rewrite হওয়া মানেই এসব extension-এর পূর্ণ সমর্থন নয়।
- Manifest-এ byte-range request সমর্থিত নয়; media segment-এর Range সমর্থিত। Extension-বিহীন HLS upstream-এ সঠিক MPEGURL content type দিতে হবে।
- লগে গোপন query URL ছড়িয়ে পড়া কমাতে Worker observability default-এ বন্ধ। Cloudflare access/analytics, external logging বা proxy ব্যবহারে নিজস্ব privacy ব্যবস্থা যাচাই করুন।

## ৮. সমস্যা হলে

- **401 / profile not authorized:** provider-এর নিবন্ধিত MAC/device তথ্য ও subscription যাচাই করুন; MAC অনুমান বা scan করবেন না।
- **কোনো চ্যানেল নেই:** Sync চালান; ভুল API path হলে সঠিক `/portal.php` বা `/server/load.php` দিন।
- **Playlist কাজ করে, video নয়:** provider IP binding, account concurrency, upstream TLS এবং আপনার Cloudflare plan পরীক্ষা করুন।
- **Token expired:** Channel পুনরায় খুলুন।

## ফাইল

```text
Nexus-Workers/
├── src/
│   ├── index.js       # Routing, SQLite state, sync, playlist, proxy
│   ├── portal.js      # Stalker/Ministra API client
│   ├── security.js    # URL policy, encryption, bounded fetch, HLS rewrite
│   └── ui.js          # Embedded dashboard; কোনো external asset নেই
├── test/
│   ├── core.test.js
│   └── integration.mjs
├── wrangler.jsonc
├── package.json
├── package-lock.json
├── .gitignore
├── LICENSE           # Repository license
└── LICENSE.worker    # Worker/upstream MIT notice
```

## লাইসেন্স ও মূল প্রকল্প

মূল প্রকল্প: https://github.com/lazyop/Nexus-Stalker2M3u8  
পর্যালোচিত upstream commit: `d35c5d659bbf9f0189fa43229deb1cb5431967dc`।

এই পোর্ট upstream-এর handshake/profile/channel-sync/create-link ধারণা ও API flow থেকে অভিযোজিত; PHP runtime বা পুরোনো filesystem persistence নয়। মূল MIT copyright notice `LICENSE.worker`-এ সংরক্ষিত আছে। বিদ্যমান repository license `LICENSE`-এ রয়েছে।
