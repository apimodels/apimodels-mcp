/**
 * Browser page for an upload link (GET /upload/<token>), 2026-11-29.
 *
 * Why: the hosted connectors run in Claude.ai, Claude Desktop and phones, where the user has no
 * terminal. Until now an upload link only accepted `curl -T`, and opening it in a browser showed a
 * 405 JSON error — so "transcribe a file on my computer" was a dead end for exactly the people the
 * directory brings in. Opening the link now shows a one-file drag-and-drop page that PUTs the file
 * to the same link and then shows the public URL to paste back into the chat.
 *
 * Self-contained: inline CSS and JS, no external requests (CSP below allows only same-origin XHR).
 * The token is in the path, so the page sends no Referer and must not be cached.
 */

/** Upload limits of POST /v1/files (also stated in the get_upload_link description). */
export const UPLOAD_LIMIT_AUDIO_MB = 10
export const UPLOAD_LIMIT_VIDEO_MB = 50

export const UPLOAD_PAGE_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
}

const STYLE = `
:root{--bg:#f7f7f5;--card:#fff;--fg:#1d1d1b;--muted:#6b6b66;--line:#e4e4df;--accent:#1d1d1b;--ok:#1f7a3d;--err:#b42318}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1e1e1c;--fg:#f2f2ee;--muted:#a3a39c;--line:#33332f;--accent:#f2f2ee;--ok:#5cc47f;--err:#f97066}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:560px;margin:0 auto;padding:40px 16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}
h1{font-size:20px;margin:0 0 6px}p{margin:0 0 12px;color:var(--muted)}
#drop{display:block;border:2px dashed var(--line);border-radius:12px;padding:32px 16px;text-align:center;cursor:pointer;margin:18px 0 12px}
#drop.over{border-color:var(--accent)}#drop strong{display:block;color:var(--fg);margin-bottom:4px}
input[type=file]{display:none}
.bar{height:6px;background:var(--line);border-radius:3px;overflow:hidden;margin:12px 0}.bar i{display:block;height:100%;width:0;background:var(--accent)}
.row{display:flex;gap:8px;margin:12px 0}.row input{flex:1;min-width:0;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg);font:13px ui-monospace,Menlo,monospace}
button{padding:10px 16px;border:0;border-radius:8px;background:var(--accent);color:var(--bg);font-weight:600;cursor:pointer}
.ok{color:var(--ok)}.err{color:var(--err)}small{color:var(--muted)}[hidden]{display:none!important}`

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

function shell(title: string, body: string, script = ''): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${STYLE}</style></head>`
    + `<body><main><div class="card">${body}</div><p style="margin-top:14px"><small>apimodels.app</small></p></main>${script ? `<script>${script}</script>` : ''}</body></html>`
}

/** The page shown when the link is valid. `ttlLeftMin` is informational; the server re-checks the token on upload. */
export function uploadPageHtml(ttlLeftMin: number): string {
  const body = `
<h1>Upload your audio or video file</h1>
<p>Choose one file. When it finishes you get a link: copy it and paste it back into your chat, for example
“Transcribe this: &lt;link&gt;”.</p>
<label id="drop" for="f"><strong>Drop a file here, or click to choose</strong>
<small>Audio up to ${UPLOAD_LIMIT_AUDIO_MB} MB · video up to ${UPLOAD_LIMIT_VIDEO_MB} MB · this link works for about ${Math.max(1, Math.round(ttlLeftMin))} more minutes</small></label>
<input type="file" id="f" accept="audio/*,video/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.webm,.mp4,.mov">
<div id="busy" hidden><p id="fname"></p><div class="bar"><i id="pct"></i></div></div>
<p id="msg" role="status"></p>
<div id="done" hidden>
<p class="ok">Uploaded. Copy this link and paste it into your chat:</p>
<div class="row"><input id="out" readonly><button id="copy" type="button">Copy</button></div>
<small>The file is stored for 30 days and is reachable by anyone who has this link.</small>
</div>`
  const script = `
var A=${UPLOAD_LIMIT_AUDIO_MB},V=${UPLOAD_LIMIT_VIDEO_MB};
var f=document.getElementById('f'),drop=document.getElementById('drop'),msg=document.getElementById('msg');
function say(t,c){msg.textContent=t;msg.className=c||''}
function isVideo(file){return /^video\\//.test(file.type)||/\\.(mp4|mov|webm)$/i.test(file.name)}
function pick(file){
  if(!file)return;
  var mb=file.size/1048576,lim=isVideo(file)?V:A;
  if(mb>lim){say('This file is '+mb.toFixed(1)+' MB; the limit for '+(isVideo(file)?'video':'audio')+' is '+lim+' MB.','err');return}
  drop.hidden=true;document.getElementById('busy').hidden=false;document.getElementById('fname').textContent=file.name;say('Uploading…');
  var u=new URL(location.href);u.searchParams.set('name',file.name);
  var x=new XMLHttpRequest();x.open('PUT',u.pathname+u.search);
  x.setRequestHeader('Content-Type',file.type||'application/octet-stream');
  x.upload.onprogress=function(e){if(e.lengthComputable)document.getElementById('pct').style.width=Math.round(e.loaded/e.total*100)+'%'};
  x.onload=function(){var j={};try{j=JSON.parse(x.responseText)}catch(e){}
    document.getElementById('busy').hidden=true;
    if(x.status===200&&j.url){say('');document.getElementById('out').value=j.url;document.getElementById('done').hidden=false}
    else{drop.hidden=false;say((j.error||('Upload failed (HTTP '+x.status+').'))+(x.status===403?'':' You can try again.'),'err')}};
  x.onerror=function(){document.getElementById('busy').hidden=true;drop.hidden=false;say('Network error. Check your connection and try again.','err')};
  x.send(file);
}
f.onchange=function(){pick(f.files[0])};
['dragenter','dragover'].forEach(function(t){drop.addEventListener(t,function(e){e.preventDefault();drop.className='over'})});
['dragleave','drop'].forEach(function(t){drop.addEventListener(t,function(e){e.preventDefault();drop.className=''})});
drop.addEventListener('drop',function(e){pick(e.dataTransfer.files[0])});
document.getElementById('copy').onclick=function(){var o=document.getElementById('out'),b=this;
  function ok(){b.textContent='Copied'}
  if(navigator.clipboard)navigator.clipboard.writeText(o.value).then(ok,function(){o.select()});else{o.select()}};`
  return shell('Upload a file · apimodels', body, script)
}

/** The page shown when the link is forged, damaged or expired. */
export function uploadExpiredHtml(): string {
  return shell('Upload link expired · apimodels', `
<h1>This upload link has expired</h1>
<p>Upload links work for 15 minutes. Go back to your chat and ask for a new one, for example
“Give me a new upload link for my recording”.</p>`)
}
