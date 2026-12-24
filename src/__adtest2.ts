import fs from 'fs';
const dir='/tmp/mtv/m3u8';
for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.m3u8')) continue;
  const txt=fs.readFileSync(dir+'/'+f,'utf8');
  const segs=txt.split('\n').filter(l=>l.trim()&&!l.trim().startsWith('#'));
  const uniq=new Set(segs).size;
  console.log(f.padEnd(18), 'segs',segs.length,'uniq',uniq,'dup',segs.length-uniq);
}
