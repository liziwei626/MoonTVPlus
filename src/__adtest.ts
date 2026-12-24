import fs from 'fs';
import path from 'path';
import { filterAdsFromM3U8Smart } from '@/lib/m3u8-ad-filter';
const dir='/tmp/mtv/m3u8';
for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.m3u8')) continue;
  const txt=fs.readFileSync(path.join(dir,f),'utf8');
  if (txt.includes('#EXT-X-STREAM-INF')) continue;
  const out=filterAdsFromM3U8Smart(f.replace('.m3u8',''), txt);
  const cnt=(s:string)=>s.split('\n').filter(l=>l.trim()&&!l.trim().startsWith('#')).length;
  console.log(`${f.padEnd(18)} ${cnt(txt)} -> ${cnt(out)} (drop ${cnt(txt)-cnt(out)})`);
}
