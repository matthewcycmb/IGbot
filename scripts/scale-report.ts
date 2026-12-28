import { createHash } from 'node:crypto';

export type ScaleSummary = {
  status: 'passed' | 'failed';
  generatedAt: string;
  version: string;
  ms: number;
  workers: number;
  total: number;
  unique: number;
  turns: number;
  passed: number;
  failed: number;
  groups: Record<string, { total: number; passed: number; turns: number }>;
  failures: { id: string; reason: string }[];
};

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const digest = (s: string) => "'sha256-" + createHash('sha256').update(s).digest('base64') + "'";
const fmt = (n: number) => Number(n).toLocaleString('en-US');

export function renderScale(report: ScaleSummary, packed: string): string {
  if (/[^A-Za-z0-9+/=]/.test(packed)) throw Error('Expected a base64 transcript archive');
  const groups = Object.entries(report.groups);
  const success = report.status === 'passed' && report.failed === 0 && report.passed === report.total;
  const title = success ? 'All scenarios passed' : 'Scenarios need review';
  const overview = groups
    .map(
      ([name, g]) => `<tr>
    <th scope="row"><button data-group="${escape(name)}">${escape(name)}</button></th>
    <td>${fmt(g.passed)} <span>/ ${fmt(g.total)}</span></td>
    <td class="${g.passed === g.total ? '' : 'red'}">${fmt(g.total - g.passed)}</td>
    <td>${fmt(g.turns)}</td></tr>`,
    )
    .join('');
  const examples = report.failures
    .map(
      (f) =>
        `<li><button data-id="${escape(f.id)}">${escape(f.id)}</button><pre>${escape(f.reason.slice(0, 700))}</pre></li>`,
    )
    .join('');
  const secs = Math.round(report.ms / 1000);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src ${digest(script)}; style-src ${digest(style)}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>IGbot · ${title}</title><style>${style}</style></head>
<body><main data-total="${Number(report.total)}" data-failed="${Number(report.failed)}">
<header><div><b>IGbot</b> Simulation report</div><code>${escape(report.version.slice(0, 12))}</code></header>
<h1><span class="signal ${success ? 'good' : 'bad'}" aria-hidden="true">${success ? '✓' : '!'}</span>${title}</h1>
<p class="note"><time datetime="${escape(report.generatedAt)}">${escape(report.generatedAt)}</time> · ${Math.floor(secs / 60)}m ${secs % 60}s · ${fmt(report.workers)} workers</p>
<dl>
<div><dt>Passed</dt><dd>${fmt(report.passed)}</dd></div>
<div><dt>Failed</dt><dd class="${success ? '' : 'red'}">${fmt(report.failed)}</dd></div>
<div><dt>Unique chats</dt><dd>${fmt(report.unique)}</dd></div>
<div><dt>Test turns</dt><dd>${fmt(report.turns)}</dd></div>
</dl>
<section><h2>Coverage</h2>
<div class="sheet"><table><thead><tr><th scope="col">Group</th><th scope="col">Passed <span>/ total</span></th><th scope="col">Failed</th><th scope="col">Turns</th></tr></thead>
<tbody>${overview}</tbody></table></div></section>
${examples ? `<section><h2>First failures</h2><ul class="sheet">${examples}</ul></section>` : ''}
<section id="browse"><h2>Explore ${fmt(report.total)} conversations</h2>
<p class="note">Synthetic conversations with simulated model decisions. No live DMs or paid calls. Search by case number, ID or words in the chat. The archive opens on this device.</p>
<form>
<input type="search" aria-label="Search conversations" placeholder="Case number, ID or text" id="query" maxlength="160">
<select id="group" aria-label="Group"><option value="">All groups</option>${groups.map(([name]) => '<option>' + escape(name) + '</option>').join('')}</select>
<label><input type="checkbox" id="failed"> Failed only</label>
<button class="primary" type="submit">Search</button>
</form>
<noscript>Turn on JavaScript to read individual conversations.</noscript>
<div id="feedback"><span id="status" role="status"></span><button type="button" id="cancel" hidden>Stop search</button></div>
<div id="results"></div>
<button id="next" hidden>Next matches →</button>
</section></main>
<script type="application/octet-stream" id="archive">${packed}</script>
<script>${script}</script></body></html>`;
}

// Read at most one page into the UI and keep the stream paused between pages.
// New searches cancel the old reader instead of retaining decompressed text.
const script = String.raw`
const $ = id => document.getElementById(id);
const total = Number(document.querySelector('main').dataset.total);
const failures = Number(document.querySelector('main').dataset.failed);
const reasons = new Map(Array.from(document.querySelectorAll('button[data-id]'),b=>[b.dataset.id,b.nextElementSibling.textContent]));
const count = n => n.toLocaleString('en-US');
const time = document.querySelector('time');
if(Number.isFinite(Date.parse(time.dateTime)))time.textContent=new Date(time.dateTime).toLocaleString('en-US',{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'});
function add(parent,tag,text,cls){
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=String(text).replace(/[\u202a-\u202e\u2066-\u2069]/g,c=>'\\u'+c.codePointAt(0).toString(16));
  parent.append(el);
  return el;
}
const failed = c => c.failure || reasons.get(c.id) || c.turns.some(t=>t.expected!==t.actual);
function display(c,open) {
  const row=add($('results'),'details',null,'sheet');
  const nav=add(row,'summary');
  const failure=failed(c);
  add(nav,'span',failure?'Failed':'Passed',failure?'bad':'good');
  add(nav,'span','#'+count(c.n),'number');
  add(nav,'strong',c.title);
  const body=add(row,'div',null,'record');
  add(body,'code',[c.id,c.group,c.zone].filter(Boolean).join(' · '));
  add(body,'p',c.why);
  if(typeof failure==='string')add(body,'pre',failure,'bad');
  const list=add(body,'ol');
  for(const turn of c.turns) {
    const line=add(list,'li');
    const meta=add(line,'div',null,'meta');
    add(meta,'b',turn.actor);
    add(meta,'span',turn.at);
    if(turn.replyTo)add(meta,'span','Reply to '+turn.replyTo);
    if(turn.reaction)add(meta,'b',turn.reaction==='add'?'Reaction added':'Reaction removed');
    if(turn.text)add(line,'p',turn.text,'bubble');
    const check=add(line,'div',null,'meta'+(turn.expected===turn.actual?'':' bad'));
    add(check,'span','Expected '+turn.expected);
    add(check,'b','Actual '+turn.actual);
    for(const message of turn.sent){
      const bubble=add(line,'div',null,'bubble reply');
      add(bubble,'b','Assistant');
      add(bubble,'div',message);
    }
    for(const p of turn.state)add(line,'div',p,'plan');
    if(turn.checks){
      const expand=add(line,'details',null,'checks');
      add(expand,'summary','Plan checks');
      add(expand,'pre',JSON.stringify({expected:turn.checks,actual:turn.observed},null,2));
    }
  }
  row.open=open;
}
async function* matches(task) {
  const encoded=$('archive').textContent;
  let cursor=0;
  const stream=new ReadableStream({
    pull(controller){
      if(cursor>=encoded.length){controller.close();return;}
      // Base64 blocks end on a multiple of four characters.
      const block=atob(encoded.slice(cursor,cursor+16384));
      cursor+=16384;
      const bytes=new Uint8Array(block.length);
      for(let i=0;i<block.length;i++)bytes[i]=block.charCodeAt(i);
      controller.enqueue(bytes);
    }
  });
  const reader=stream.pipeThrough(new DecompressionStream('gzip')).pipeThrough(new TextDecoderStream()).getReader();
  let tail='',n=0,last=performance.now();
  try {
    while(task===active){
      const {done,value}=await reader.read();
      const lines=(tail+(value||'')).split('\n');
      tail=done?'':lines.pop();
      for(const line of lines){
        if(!line.trim())continue;
        if(active!==task)return;
        n++;
        if(n%250===0 && performance.now()-last>75){
          $('status').textContent='Read '+count(n)+' of '+count(total)+' conversations…';
          await new Promise(resolve=>setTimeout(resolve,0));
          if(active!==task)return;
          last=performance.now();
        }
        if(task.number && n!==task.number)continue;
        if(task.exact && !line.includes(task.exact))continue;
        if(task.query && !task.number && !task.exact && !/["\\]/.test(task.query) && !line.toLowerCase().includes(task.query))continue;
        const c=JSON.parse(line);
        if(c.n!==n)throw Error('Unexpected record order');
        if(task.exact && c.id.toLowerCase()!==task.query)continue;
        if(task.group && c.group!==task.group)continue;
        if(task.failed && !failed(c))continue;
        if(task.query && !task.number && !task.exact) {
          const fields=[c.id,c.title,c.why,c.failure,c.zone,c.group];
          for(const t of c.turns)fields.push(t.actor,t.text,t.actual,t.expected,...t.sent,...t.state);
          if(!fields.some(v=>v && v.toLowerCase().includes(task.query)))continue;
        }
        yield c;
        if(task.number || task.exact)return;
      }
      if(done){
        if(n!==total)throw Error('Incomplete archive');
        return;
      }
    }
  } finally {
    await reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}
let active;
function stop(){
  const task=active;
  active=null;
  if(task)void task.records.return().catch(()=>{});
  $('cancel').hidden=$('next').hidden=true;
}
async function page(task){
  $('next').hidden=true;
  $('cancel').hidden=false;
  $('status').textContent='Reading local archive…';
  const rows=[];
  try {
    while(rows.length<20){
      const item=await task.records.next();
      if(task!==active)return;
      if(item.done)break;
      rows.push(item.value);
    }
    if(rows.length)$('results').replaceChildren();
    for(const r of rows)display(r,rows.length===1);
    const from=task.found+1;
    task.found+=rows.length;
    const more=rows.length===20 && rows.at(-1).n<total && (!task.failed||task.found<failures);
    $('status').textContent=rows.length ? 'Showing matches '+count(from)+'–'+count(task.found) :
      task.found ? 'End of results' : 'No matches. Try another search or clear the filters.';
    $('cancel').hidden=true;
    $('next').hidden=!more;
    if(!more)stop();
  }catch(error){
    if(task!==active)return;
    $('status').textContent='Unable to read this archive. Regenerate the report and try again.';
    stop();
  }
}
function search(){
  stop();
  $('results').replaceChildren();
  if(typeof DecompressionStream==='undefined'||typeof TextDecoderStream==='undefined'){
    $('status').textContent='Use a current version of Chrome, Edge, Safari or Firefox to read the conversations.';
    return;
  }
  const query=$('query').value.trim().toLowerCase();
  const task={query,group:$('group').value,failed:$('failed').checked,found:0,exact:/^[a-z]+-\d+$/.test(query)?JSON.stringify(query):''};
  if(/^#?\d+$/.test(query)){
    task.number=Number(query.replace('#',''));
    if(!task.number||task.number>total){
      $('status').textContent='Choose a case number from 1 to '+count(total)+'.';
      return;
    }
  }
  if(task.failed && failures===0){$('status').textContent='No failed scenarios.';return;}
  active=task;
  task.records=matches(task);
  page(task);
}
document.querySelector('form').addEventListener('submit',e=>{e.preventDefault();search()});
$('next').onclick=()=>{if(active)page(active);$('browse').scrollIntoView()};
$('cancel').onclick=()=>{stop();$('status').textContent='Search stopped.'};
document.querySelectorAll('button[data-group],button[data-id]').forEach(button=>{
  button.onclick=()=>{
    $('query').value=button.dataset.id||'';
    $('group').value=button.dataset.group||'';
    $('failed').checked=false;
    search();
    $('browse').scrollIntoView();
  };
});
`;

const style = `
*{box-sizing:border-box}
[hidden]{display:none!important}
:root{--line:#e2dcd6;--mute:#6a625d;--tint:#f5efe9;--ink:#2a2422;--sheet:#fff;--page:#fcfaf7;--light:#f2efff;--accent:#6541a9;--red:#a91e35;--pink:#ffebee;--green:#156045;--mint:#e1f5ec}
body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{width:min(960px,92%);margin:0 auto 90px}
header,#feedback,form,summary,.meta,h1{display:flex;align-items:center;gap:14px}
header,#feedback{justify-content:space-between}
header{padding:22px 0 16px;margin-bottom:28px;border-bottom:1px solid var(--line)}
header b{font-size:22px;letter-spacing:-1px;margin-right:10px;color:var(--ink)}
header,.note,dt,code,.plan,.meta,.number,#feedback,thead,td span{color:var(--mute)}
code,pre{font:13px/1.5 ui-monospace,Menlo,monospace}
section{margin-top:28px}
h1,h2{font-family:Georgia,serif;font-weight:400;letter-spacing:-.045em;line-height:1.12;margin:0}
h1{font-size:clamp(30px,5.7vw,52px)}
h2{font-size:clamp(25px,5vw,32px);margin-bottom:12px}
.signal{font:600 .55em/1 system-ui;display:grid;place-items:center;border-radius:50%;width:1.5em;height:1.5em;flex:none}
.note{margin:8px 0 16px;font-size:14px}
dl,.sheet,input[type=search],select{background:var(--sheet);border-radius:15px;border:1px solid var(--line)}
dl{display:grid;grid-template-columns:repeat(4,1fr);padding:18px 0;margin:0}
dl div{padding:0 20px}
dl div+div{border-left:1px solid var(--line)}
dt,thead,#feedback{font-size:14px}
dd{margin:3px 0 0;font-size:31px;font-weight:560;line-height:1.2;letter-spacing:-1px}
dd,td{font-variant-numeric:tabular-nums}
table{border-collapse:collapse;width:100%;text-align:right}
th,td{padding:0 18px}
thead th{padding-block:10px;font-weight:500}
th:first-child{text-align:left}
tbody tr,ol li,ul li+li,.record{border-top:1px solid var(--line)}
button,input,select{font:inherit;min-height:44px;color:inherit}
button,label,select,input[type=checkbox],summary{cursor:pointer}
button{border:0;padding:0;text-align:left;color:var(--accent);font-weight:600;background:transparent}
button:hover{text-decoration:underline}
input[type=search],select,button.primary{padding:10px 13px;border-radius:11px;min-width:0;font-size:16px}
input[type=search]{flex:1}
input::placeholder{color:var(--mute)}
button.primary{background:var(--ink);color:var(--page);padding-inline:22px;text-align:center}
input[type=checkbox]{accent-color:var(--accent);width:18px;margin:0}
label{display:flex;align-items:center;gap:6px}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
#feedback{margin:12px 0}
details.sheet{margin:10px 0}
summary{list-style:none;min-height:55px;padding:12px 18px}
summary::-webkit-details-marker{display:none}
summary:after{content:"";border:solid var(--mute);border-width:0 1.5px 1.5px 0;transform:rotate(45deg);width:7px;height:7px;flex:none;margin:0 2px 4px auto}
details[open]>summary:after{transform:rotate(225deg);margin-block:4px 0}
summary strong{font-weight:600}
summary:hover strong{color:var(--accent)}
ul,ol{list-style:none;padding:0;margin:0}
ul{max-height:300px;overflow:auto}
ul li,.record{padding:12px 18px}
summary span:first-child{border-radius:100px;display:inline-block;padding:4px 10px;font-size:13px;font-weight:600}
.bad,.red{color:var(--red)}
.bad{background:var(--pink)}
.good{background:var(--mint);color:var(--green)}
.meta,.plan,.number,.checks{font-size:13px}
pre{white-space:pre-wrap;padding:10px;border-radius:10px;max-height:18em;overflow:auto;margin:0}
ol li{padding:14px 0}
.meta{flex-wrap:wrap;gap:4px 16px}
.meta.bad{padding:4px 8px;border-radius:6px}
.meta:not(.bad) b{color:var(--ink)}
.bubble{margin:8px 0;white-space:pre-wrap;unicode-bidi:plaintext;border-radius:12px;background:var(--tint);width:fit-content;padding:10px 14px;max-width:min(100%,580px)}
.reply{background:var(--light);margin-left:auto}
.reply b{display:block;margin-bottom:3px;font-size:13px;color:var(--accent)}
.plan{margin-top:9px}
.checks summary{padding:0;min-height:40px;color:var(--accent);width:fit-content}
@media(max-width:700px){
  main{width:calc(100% - 28px)}
  header{padding:16px 0;font-size:13px;margin-bottom:22px}header b{font-size:19px;margin-right:6px}
  section{margin-top:22px}
  h1{gap:9px}
  dl{grid-template-columns:1fr 1fr;gap:14px 0;padding:14px 0}
  dl div{padding:0 12px}
  dl div:nth-child(3){border:0}
  dt,thead,table{font-size:13px}
  dd{font-size:26px}
  th,td{padding-inline:6px}
  td span{white-space:nowrap}
  th:first-child{padding-left:10px}
  td:last-child,th:last-child{padding-right:10px}
  form{flex-wrap:wrap;gap:6px}
  input[type=search]{flex-basis:100%}
  select{flex:1}
  button.primary{width:100%}
  label{font-size:14px}
  details.sheet>summary{display:grid;grid-template-columns:auto 1fr auto;gap:7px 10px;padding:12px 14px}
  summary strong{grid-column:1/3;grid-row:2}
  details.sheet>summary:after{grid-column:3;grid-row:1/3}
  summary span:first-child{font-size:12px;padding:2px 8px}
  .record,ul li{padding-inline:14px}
}
@media(max-width:450px){td span,th span{display:block} th:first-child{width:36%}}
@media(prefers-color-scheme:dark){
  :root{color-scheme:dark;--line:#433f40;--mute:#bfb4aa;--tint:#3a3331;--ink:#f9f3ea;--sheet:#252324;--page:#1d1b1b;--light:#382e50;--accent:#c6adff;--red:#ff9caf;--pink:#4b242e;--green:#97dfbe;--mint:#173d31}
}
`;
