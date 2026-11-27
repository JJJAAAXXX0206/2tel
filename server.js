// Shaxsiy monitoring relay serveri - sof Node.js (tashqi kutubxonasiz)
// Telefondan JPEG kadrlarni POST /push orqali oladi, brauzerga MJPEG (GET /view).
// Egasining o'z SMS/bildirishnomalarini POST /notif orqali oladi, GET /notifs bilan ko'rsatadi.
//
// v2 o'zgarishlari:
//  - Bildirishnomalar DISKKA saqlanadi (/data/notifs.json). Server qayta ishga tushsa ham yo'qolmaydi.
//  - Har bir yozuvga barqaror id beriladi.
//  - POST/GET /delnotif?token=..&id=ID — bitta yozuvni o'chiradi. id=all => hammasini tozalaydi.
//  Video (ekran kadrlari) avvalgidek diskka saqlanmaydi, faqat jonli uzatiladi.
const https = require('https');
const fs = require('fs');
const { URL } = require('url');

const PORT = 8443;
const MAX_NOTIFS = 500;

// Token KODDA saqlanmaydi — faqat VPS'dagi /mon/token faylida (yoki MON_TOKEN muhit
// o'zgaruvchisida). Shu sabab server.js'ni ochiq saqlasa ham parol sir qoladi.
let TOKEN = (process.env.MON_TOKEN || '').trim();
try { const t = fs.readFileSync('/mon/token', 'utf8').trim(); if (t) TOKEN = t; } catch (e) {}
if (!TOKEN) {
  console.error('XATO: token topilmadi. /opt/mon/token fayliga tokenni yozing.');
  process.exit(1);
}

// Bildirishnomalar saqlanadigan fayl. /mon faqat-o'qish bo'lishi mumkin (certlar uchun),
// shuning uchun yoziladigan papkani tanlaymiz: avval /data (host volume), bo'lmasa /tmp.
const os = require('os');
function pickDataFile() {
  const candidates = ['/data', '/tmp', os.tmpdir()];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const test = dir + '/.w';
      fs.writeFileSync(test, 'x');
      fs.unlinkSync(test);
      return dir + '/notifs.json';
    } catch (e) { /* keyingisini sinab ko'ramiz */ }
  }
  return '/tmp/notifs.json';
}
const DATA_FILE = pickDataFile();

const opts = {
  key: fs.readFileSync('/mon/key.pem'),
  cert: fs.readFileSync('/mon/cert.pem'),
};

let viewers = [];      // MJPEG oqimidagi brauzerlar/ilovalar (ServerResponse)
let lastFrame = null;  // oxirgi kadr (faqat xotirada)
let notifs = [];       // saqlanadigan bildirishnomalar/SMS
let seq = 0;           // id hisoblagich

// --- Diskdan yuklash ---
try {
  const raw = fs.readFileSync(DATA_FILE, 'utf8');
  const obj = JSON.parse(raw);
  if (obj && Array.isArray(obj.notifs)) notifs = obj.notifs;
  if (obj && typeof obj.seq === 'number') seq = obj.seq;
  console.log('Yuklandi: ' + notifs.length + ' ta bildirishnoma');
} catch (e) { /* fayl yo'q - birinchi ishga tushish */ }

// --- Diskka saqlash ---
function saveNow() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify({ seq: seq, notifs: notifs })); }
  catch (e) { /* ignore */ }
}

// Debounce: tez-tez kelgan yozuvlarni har safar emas, 800ms da bir marta saqlaydi.
let saveTimer = null;
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveNow(); }, 800);
}

// Konteyner to'xtatilganda (docker restart = SIGTERM) so'nggi holatni darhol saqlaymiz,
// shunda o'chirilgan yozuv qaytib kelmaydi va eng yangi yozuvlar yo'qolmaydi.
function shutdown() { saveNow(); process.exit(0); }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

function noauth(res) { res.writeHead(401); res.end('unauthorized'); }

function sendFrame(res, frame) {
  res.write('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ' + frame.length + '\r\n\r\n');
  res.write(frame);
  res.write('\r\n');
}

const server = https.createServer(opts, (req, res) => {
  let u;
  try { u = new URL(req.url, 'https://localhost'); } catch (e) { res.writeHead(400); return res.end(); }
  const token = u.searchParams.get('token');
  const path = u.pathname;

  if (path === '/push' && req.method === 'POST') {
    if (token !== TOKEN) return noauth(res);
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const frame = Buffer.concat(chunks);
      if (frame.length > 0) {
        lastFrame = frame;
        for (const v of viewers) { try { sendFrame(v, frame); } catch (e) {} }
      }
      res.writeHead(200); res.end('ok');
    });
    req.on('error', () => { try { res.end(); } catch (e) {} });
    return;
  }

  // Egasining SMS/bildirishnomasi keladi (JSON). 2-tel offline bo'lsa, internet
  // qaytgach navbatdagi hammasini ketma-ket yuboradi - har biri shu yerga tushadi.
  if (path === '/notif' && req.method === 'POST') {
    if (token !== TOKEN) return noauth(res);
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size < 65536) chunks.push(c); });
    req.on('end', () => {
      try {
        const obj = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        notifs.push({
          id: ++seq,
          t: obj.t || Date.now(),
          src: String(obj.src || '').slice(0, 16),
          app: String(obj.app || '').slice(0, 120),
          title: String(obj.title || '').slice(0, 300),
          text: String(obj.text || '').slice(0, 1000),
        });
        if (notifs.length > MAX_NOTIFS) notifs = notifs.slice(-MAX_NOTIFS);
        saveSoon();
      } catch (e) { /* ignore bad json */ }
      res.writeHead(200); res.end('ok');
    });
    req.on('error', () => { try { res.end(); } catch (e) {} });
    return;
  }

  // Bitta yoki barcha yozuvni o'chirish (1-teldan: keraksizlarni tozalash).
  if (path === '/delnotif') {
    if (token !== TOKEN) return noauth(res);
    const id = u.searchParams.get('id');
    if (id === 'all') {
      notifs = [];
    } else {
      const n = parseInt(id, 10);
      if (!isNaN(n)) notifs = notifs.filter(x => x.id !== n);
    }
    saveSoon();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify({ ok: true, left: notifs.length }));
    return;
  }

  // Viewer bildirishnomalarni so'raydi (JSON) - eng yangisi birinchi.
  if (path === '/notifs') {
    if (token !== TOKEN) return noauth(res);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify(notifs.slice(-MAX_NOTIFS).reverse()));
    return;
  }

  if (path === '/view') {
    if (token !== TOKEN) return noauth(res);
    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
      'Cache-Control': 'no-cache',
      'Connection': 'close',
    });
    viewers.push(res);
    if (lastFrame) { try { sendFrame(res, lastFrame); } catch (e) {} }
    req.on('close', () => { viewers = viewers.filter(v => v !== res); });
    return;
  }

  if (path === '/' || path === '/index.html') {
    const html = '<!doctype html><html><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<title>Monitor</title><style>'
      + 'body{margin:0;background:#000;color:#ddd;font-family:sans-serif}'
      + '#wrap{display:flex;flex-direction:column;min-height:100vh}'
      + '#top{padding:8px;background:#111;text-align:center;font-size:14px}'
      + '#main{flex:1;display:flex;flex-wrap:wrap}'
      + '#scr{flex:2;min-width:280px;display:flex;align-items:center;justify-content:center;background:#000}'
      + '#scr img{max-width:100%;max-height:90vh}'
      + '#feed{flex:1;min-width:240px;max-height:92vh;overflow:auto;background:#0d0d0d;border-left:1px solid #222}'
      + '.n{padding:8px 10px;border-bottom:1px solid #1c1c1c;position:relative}'
      + '.n .a{color:#6cf;font-size:12px}'
      + '.n .ti{font-weight:bold;font-size:14px;margin-top:2px}'
      + '.n .tx{font-size:14px;color:#eee;margin-top:2px;word-break:break-word}'
      + '.n .tm{color:#777;font-size:11px;margin-top:2px}'
      + '.n .x{position:absolute;top:6px;right:8px;color:#f85149;cursor:pointer;font-size:16px;padding:2px 6px}'
      + '.code{background:#243}.n.code .tx{color:#9f9}'
      + '</style></head><body><div id="wrap">'
      + '<div id="top">Ulanmoqda...</div>'
      + '<div id="main"><div id="scr"><img id="s" alt="ekran"></div>'
      + '<div id="feed"></div></div></div>'
      + '<script>'
      + 'var tok=localStorage.getItem("montok")||prompt("Parol (token):");'
      + 'if(tok){localStorage.setItem("montok",tok);'
      + 'var img=document.getElementById("s");'
      + 'img.onload=function(){document.getElementById("top").textContent="Jonli"};'
      + 'img.src="/view?token="+encodeURIComponent(tok);'
      + 'function esc(s){var d=document.createElement("div");d.textContent=s==null?"":s;return d.innerHTML;}'
      + 'function tm(t){try{return new Date(t).toLocaleTimeString();}catch(e){return "";}}'
      + 'function hasCode(s){return /\\b\\d{4,8}\\b/.test(s||"");}'
      + 'function del(id){fetch("/delnotif?token="+encodeURIComponent(tok)+"&id="+id).then(function(){load();});}'
      + 'function load(){fetch("/notifs?token="+encodeURIComponent(tok)).then(r=>r.json()).then(function(a){'
      + 'var h="";for(var i=0;i<a.length;i++){var n=a[i];var c=hasCode(n.text)||hasCode(n.title);'
      + 'h+=\'<div class="n\'+(c?" code":"")+\'">\'+\'<span class="x" onclick="del(\'+n.id+\')">&times;</span>\''
      + '+\'<div class="a">\'+esc(n.app)+(n.src=="sms"?" (SMS)":"")+\'</div>\''
      + '+\'<div class="ti">\'+esc(n.title)+\'</div>\'+\'<div class="tx">\'+esc(n.text)+\'</div>\''
      + '+\'<div class="tm">\'+tm(n.t)+\'</div></div>\';}'
      + 'document.getElementById("feed").innerHTML=h;}).catch(function(){});}'
      + 'load();setInterval(load,3000);}'
      + '</script></body></html>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }

  res.writeHead(404); res.end('not found');
});

server.listen(PORT, () => console.log('Monitor relay :' + PORT + ' | data: ' + DATA_FILE + ' | ' + notifs.length + ' ta yozuv'));
