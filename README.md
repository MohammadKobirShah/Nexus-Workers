# Nexus — Cloudflare Workers সংস্করণ

মূল PHP প্রকল্প [lazyop/Nexus-Stalker2M3u8](https://github.com/lazyop/Nexus-Stalker2M3u8)-এর কার্যপ্রবাহ অনুসরণ করে JavaScript-এ তৈরি Cloudflare Workers পোর্ট। PHP, Apache, `.htaccess`, আলাদা সার্ভার বা KV namespace প্রয়োজন নেই। একটি **SQLite-backed Durable Object** কনফিগারেশন, সেশন ও চ্যানেল সংরক্ষণ করে।

**এটি সোর্স-কোড প্যাকেজ; আপনার Cloudflare অ্যাকাউন্টে এখনো deploy করা হয়নি।** শুধুমাত্র নিজের বৈধ সাবস্ক্রিপশন ও অনুমোদিত পোর্টাল/ডিভাইসের সঙ্গে ব্যবহার করুন। এটি সাবস্ক্রিপশন, DRM বা পোর্টালের অনুমতি অতিক্রম করার ব্যবস্থা নয়।

## কী আছে

- মোবাইল-উপযোগী ড্যাশবোর্ড, প্রশাসকের লগইন, পাঁচ মিনিট নিষ্ক্রিয় থাকলে সেশনের মেয়াদ শেষ।
- Portal handshake → profile initialization → token verification/refresh।
- MAC, model, serial, device IDs ও signature দেওয়ার সুবিধা।
- `get_all_channels` এবং প্রয়োজন হলে ধাপে ধাপে paginated sync; অসমাপ্ত sync resume করা যায়।
- চ্যানেলের নাম/ক্যাটাগরি দিয়ে খোঁজা, ১০০টি করে তালিকা দেখা।
- ব্যক্তিগত M3U URL, ডাউনলোড এবং key rotation।
- Direct redirect অথবা streaming proxy মোড।
- HLS variant/media playlist, segment এবং `URI="..."`-যুক্ত key/map ইত্যাদির URL rewriting।
- Binary stream সরাসরি pipe করা হয়; সমর্থিত upstream-এর জন্য `Range`, `Content-Range`, `206` ও `HEAD`।
- মূল প্রকল্পের XOR-এর পরিবর্তে AES-GCM encrypted, authenticated playback capability।
- নির্দিষ্ট upstream host allowlist, redirect validation, CSRF header এবং login rate limiting।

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

প্রথম deploy-এর পর প্রয়োজনীয় secrets বসান:

```bash
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put APP_SECRET
```

- `ADMIN_PASSWORD`: অন্তত ১২ অক্ষর; দীর্ঘ, অনন্য password ব্যবহার করুন।
- `APP_SECRET`: অন্তত ৩২ অক্ষরের শক্তিশালী random secret। এটি তৈরির উদাহরণ:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

প্রতিটি `secret put`-এর prompt-এ সংশ্লিষ্ট মান paste করুন। **Secret কখনো `wrangler.jsonc`, Git বা সাধারণ ডকুমেন্টে লিখবেন না।** Secrets বসানোর আগে API-তে `503` দেখানো স্বাভাবিক।

ডিফল্ট username: **`admin`**। এটি পরিবর্তন করতে `wrangler.jsonc`-এর `vars.ADMIN_USER` বদলে পুনরায় deploy করুন।

Deploy কমান্ডে দেখানো HTTPS URL খুলে লগইন করুন। পরবর্তীতে কোড আপডেটের জন্য `npm run deploy` যথেষ্ট। বিদ্যমান Durable Object binding/name/migration না বুঝে পরিবর্তন করবেন না; তাতে আগের ডেটা অপ্রাপ্য হতে পারে।

## ৩. পোর্টাল চালু করা

1. Portal URL দিন, যেমন `https://portal.your-provider.com/c/`। `/stalker_portal/c/`, `/server/load.php`, `/portal.php` বা custom subpath-ও গ্রহণ করা হয়।
2. আপনার বৈধ অ্যাকাউন্টে নিবন্ধিত MAC দিন। প্রয়োজন হলে provider-এর দেওয়া serial, device IDs ও signature দিন। অনুমোদিত ডিভাইস সীমা প্রযোজ্য।
3. **Connect & verify** চাপুন। সফল profile ছাড়া নতুন কনফিগারেশন সংরক্ষণ হয় না।
4. **Sync channels** চাপুন। সম্পূর্ণ তালিকা সরাসরি না পেলে ড্যাশবোর্ড প্রতি request-এ একটি page আনে। ব্রাউজার বন্ধ করলে বা request ব্যর্থ হলে পরে লগইন করে **Resume sync** করা যায়। এক ঘণ্টা পর sync job-এর মেয়াদ শেষ হয়; তখন নতুন sync শুরু করুন।
5. **Copy URL** দিয়ে playlist URL নিয়ে VLC/TiviMate/অন্য player-এ ব্যবহার করুন।

একবারে একটি sync পরিচালনা করুন। একাধিক browser tab থেকে একই sync চালাবেন না। Sync-এর সময় আগের playlist চালু থাকে; সফল হলে staging তালিকা atomically বর্তমান তালিকার জায়গা নেয়। খালি/ব্যর্থ sync আগের চ্যানেল মুছে দেয় না। পোর্টাল URL বা MAC পরিবর্তন করলে আগের তালিকা পরিষ্কার হয়।

### Stream host allowlist

পোর্টালের নিজস্ব `host:port` শুরু থেকেই অনুমোদিত থাকে। অন্য CDN-এ stream, redirect, key বা segment থাকলে তার **সঠিক hostname এবং প্রয়োজনে port** যোগ করুন:

```text
cdn.your-provider.com, media.your-provider.com:8080
```

এখানে `https://`, path বা wildcard দেবেন না। **Save stream settings** দিয়ে পুনরায় handshake ছাড়াই তালিকা বা proxy মোড বদলানো যায়। অজানা host স্বয়ংক্রিয়ভাবে অনুমোদিত হয় না। Redirect-এর প্রতিটি ধাপ allowlist-এ থাকতে হবে।

### Direct বনাম proxy

- **Proxy চালু:** Worker-এর encrypted URL দিয়ে HLS ও binary media আনা হয়। Portal bearer token/MAC cookie শুধু পোর্টালের একই origin-এ পাঠানো হয়, CDN-এ নয়।
- **Proxy বন্ধ:** `create_link` দিয়ে URL resolve করে player-কে `302` redirect দেওয়া হয়। Player সরাসরি provider-এর stream নেয়; provider URL player দেখতে পারে।

Provider যদি IP binding, নির্দিষ্ট network, concurrent connection limit বা Cloudflare IP block ব্যবহার করে, এই পোর্টে প্লেব্যাক নাও চলতে পারে। Provider-এর অনুমোদিত ব্যবহারের নিয়ম মেনে চলুন।

## ৪. নিজের কম্পিউটারে চালানো

```bash
npm ci
cp .dev.vars.example .dev.vars
```

`.dev.vars`-এ উদাহরণের পরিবর্তে নিজের development password ও random secret দিন। তারপর:

```bash
npm run dev
```

Wrangler-এর দেখানো স্থানীয় URL খুলুন। Development data `.wrangler/`-এ থাকে এবং production থেকে আলাদা। `.dev.vars` Git-এ দেবেন না। Development server `0.0.0.0`-এ bind করে; বিশ্বাসযোগ্য network-এ চালান, production হিসেবে প্রকাশ করবেন না।

## ৫. পরীক্ষা ও build

```bash
npm run check
npm test
npm run test:integration
npm run bundle
```

- `npm test`: ১০টি unit test—URL validation, encrypted token, HLS rewriting, redirect credential stripping, playlist escaping, portal response normalization ইত্যাদি।
- `npm run test:integration`: আসল Worker runtime ও SQLite Durable Object-এর সঙ্গে একটি mock portal দিয়ে পূর্ণ lifecycle পরীক্ষা। এতে login/CSRF, connect, sync, M3U, nested HLS, key fetch, byte-range segment, HEAD, paginated sync, failed-sync preservation, direct mode, key revocation ও logout পরীক্ষা হয়। কোনো বাস্তব IPTV service-এ request যায় না।
- `npm run bundle`: deploy না করে `.test-build/index.js` তৈরি করে। এটি build যাচাইয়ের জন্য; নিয়মিত deploy-এ `src/index.js` এবং `wrangler.jsonc` ব্যবহার করুন।

কোড তৈরি করার সময় unit ও mock integration পরীক্ষাগুলো পাস করেছে। **কোনো আসল provider-এর account বা live playback পরীক্ষা করা হয়নি।** আপনার পোর্টালের API variant ভিন্ন হলে সামঞ্জস্যের পরিবর্তন প্রয়োজন হতে পারে।

## ৬. API সংক্ষেপ

| Method | Path | কাজ |
| --- | --- | --- |
| GET | `/health` | সার্ভিসের health; portal connectivity পরীক্ষা নয় |
| POST | `/api/login` | `{username,password}` দিয়ে session cookie |
| GET | `/api/state` | sanitized configuration, count, playlist URL |
| POST | `/api/connect` | `{url,mac,model,streamHosts,proxy,sn,device_id,device_id2,signature}` |
| POST | `/api/settings` | `{streamHosts,proxy}` পরিবর্তন |
| POST | `/api/sync/start` | নতুন sync |
| POST | `/api/sync/step` | পরবর্তী page; `done:true` হওয়া পর্যন্ত |
| GET | `/api/channels?q=News&offset=0` | ১০০টি করে চ্যানেল |
| POST | `/api/rotate-key` | পুরোনো playlist ও capability revoke |
| POST | `/api/disconnect` | পোর্টাল/চ্যানেল মুছে key rotate |
| POST | `/api/logout` | বর্তমান session বাতিল |
| GET/HEAD | `/playlist.m3u?key=...` | ব্যক্তিগত M3U |
| GET/HEAD | `/playlist.php?key=...` | M3U-এর alias; পুরোনো XOR URL compatible নয় |
| GET/HEAD | `/play/CHANNEL_ID?key=...` | Channel resolve ও redirect |
| GET/HEAD | `/proxy?t=...` | Worker-সৃষ্ট encrypted capability দিয়ে media |

সব API mutation-এ `Content-Type: application/json` এবং `X-Nexus-Client: dashboard` লাগবে। Browser-এর `Origin` থাকলে সেটি Worker origin-এর সঙ্গে মিলতে হবে। Login ছাড়া অন্য admin API-তে session cookie আবশ্যক। শুধু স্বাস্থ্য পরীক্ষাটি public।

## ৭. নিরাপত্তা ও সীমাবদ্ধতা

- **Playlist URL একটি bearer credential।** যার কাছে আছে সে আপনার চ্যানেল চালাতে পারে। লগ/স্ক্রিনশট/পাবলিক পেজে দেবেন না। সন্দেহ হলে **Rotate key** চাপুন এবং player-গুলোতে নতুন URL দিন।
- Child playback capability ছয় ঘণ্টা মেয়াদি। দীর্ঘ live session-এ মেয়াদ শেষ হলে channel পুনরায় খুলুন; নতুন capability তৈরি হবে। Key rotation ভবিষ্যৎ request আটকায়, ইতোমধ্যে চলমান binary response তাৎক্ষণিক বিচ্ছিন্ন করে না।
- Password বদলালে আগের session সর্বোচ্চ পাঁচ মিনিট নিষ্ক্রিয় থাকার পরে শেষ হবে; জরুরি প্রয়োজনে Worker access বন্ধ করুন। `APP_SECRET` বদলালে পুরোনো encrypted capability অবৈধ হয়, কিন্তু playlist key নিজে থেকে বদলায় না। আলাদাভাবে **Rotate key** করুন।
- TLS certificate যাচাই বন্ধ করা হয়নি। Invalid/self-signed certificate-যুক্ত upstream-এর সঙ্গে কাজ নাও করতে পারে।
- Allowlist-এর সব hostname আপনার বিশ্বাসযোগ্য provider-এর হতে হবে। Private/local IP ও কিছু reserved hostname সরাসরি আটকানো হয়, IPv6 address সমর্থিত নয়। এটি DNS pinning বা পূর্ণ DNS-rebinding প্রতিরোধ নয়। Admin কেবল trusted domain কনফিগার করবেন।
- Durable Object storage-এ portal config ও token থাকে; Cloudflare account access সুরক্ষিত রাখুন। Dashboard API token বা portal password প্রকাশ করে না। Public playlist-এ provider-এর logo URL থাকতে পারে।
- এই সংস্করণ single-admin, single-portal এবং ছোট ব্যক্তিগত deployment-এর জন্য। সমস্ত storage/proxy request একই Durable Object দিয়ে যায়; বড় public relay হিসেবে scale-test করা হয়নি। Account quotas, CPU, storage এবং request limits প্রযোজ্য।
- Channels সর্বোচ্চ ৫০,০০০; pagination safety limit ১,০০০ page। Portal JSON body সর্বোচ্চ ১৬ MiB, HLS manifest ২ MiB, admin JSON ১৬ KiB। বড় তালিকার parsing বা প্রচুর HLS URL encryption plan-এর CPU/memory সীমায় পড়তে পারে।
- Upstream response headers-এর জন্য ২০ সেকেন্ড timeout; buffered JSON/manifest body-এর জন্য ৩০ সেকেন্ড। Binary stream body সম্পূর্ণ buffer করা হয় না।
- HLS variable substitution (`EXT-X-DEFINE`), custom client query forwarding, পূর্ণ low-latency HLS negotiation, DASH, RTMP/RTSP, transcoding, EPG generation, VOD catalogue, background cron sync এবং DRM license processing বাস্তবায়িত নয়। `URI="..."` rewrite হওয়া মানেই এসব extension-এর পূর্ণ সমর্থন নয়।
- Manifest-এ byte-range request সমর্থিত নয়; media segment-এর Range সমর্থিত। Extension-বিহীন HLS upstream-এ সঠিক MPEGURL content type দিতে হবে।
- লগে গোপন query URL ছড়িয়ে পড়া কমাতে Worker observability default-এ বন্ধ। Cloudflare access/analytics, external logging বা proxy ব্যবহারে নিজস্ব privacy ব্যবস্থা যাচাই করুন।

## ৮. সমস্যা হলে

- **503 / secrets first:** production secrets বসান; স্থানীয় হলে `.dev.vars` পরীক্ষা করুন।
- **401 / profile not authorized:** provider-এর নিবন্ধিত MAC/device তথ্য ও subscription যাচাই করুন; MAC অনুমান বা scan করবেন না।
- **429 / login attempts:** একই IP থেকে পাঁচটি প্রচেষ্টার পর ১৫ মিনিট অপেক্ষা করতে হয়।
- **Upstream host is not allowed:** provider-এর পরিচিত stream/CDN hostname ও port stream settings-এ যোগ করুন। Error-এ গোপন stream URL প্রকাশ করা হয় না।
- **কোনো চ্যানেল নেই:** Sync চালান; ভুল API path হলে সঠিক `/portal.php` বা `/server/load.php` দিন।
- **Playlist কাজ করে, video নয়:** CDN allowlist, provider IP binding, account concurrency, upstream TLS এবং আপনার Cloudflare plan পরীক্ষা করুন।
- **Token expired:** Channel পুনরায় খুলুন।

## ফাইল

```text
Nexus-Workers/
├── src/
│   ├── index.js       # Routing, auth, SQLite state, sync, playlist, proxy
│   ├── portal.js      # Stalker/Ministra API client
│   ├── security.js    # URL policy, encryption, bounded fetch, HLS rewrite
│   └── ui.js          # Embedded dashboard; কোনো external asset নেই
├── test/
│   ├── core.test.js
│   └── integration.mjs
├── wrangler.jsonc
├── package.json
├── package-lock.json
├── .dev.vars.example
├── .gitignore
├── LICENSE           # Repository license
└── LICENSE.worker    # Worker/upstream MIT notice
```

## লাইসেন্স ও মূল প্রকল্প

মূল প্রকল্প: https://github.com/lazyop/Nexus-Stalker2M3u8  
পর্যালোচিত upstream commit: `d35c5d659bbf9f0189fa43229deb1cb5431967dc`।

এই পোর্ট upstream-এর handshake/profile/channel-sync/create-link ধারণা ও API flow থেকে অভিযোজিত; PHP runtime বা পুরোনো filesystem persistence নয়। মূল MIT copyright notice `LICENSE.worker`-এ সংরক্ষিত আছে। বিদ্যমান repository license `LICENSE`-এ রয়েছে।
