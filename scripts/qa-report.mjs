import { createHash } from 'node:crypto';

// Reports are opened directly from disk. Render test inputs only as escaped text,
// including invisible direction controls that might otherwise disguise a failure.
const escape = (value) =>
  String(value ?? '')
    .replace(
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,
      (char) => '\\u' + char.codePointAt(0).toString(16).padStart(4, '0'),
    )
    .replace(
      /[&<>"']/g,
      (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
    );
const nonceHash = (source) => "'sha256-" + createHash('sha256').update(source).digest('base64') + "'";
const groups = new Map([
  ['invite', 'Invitations'],
  ['venue', 'Venues'],
  ['change', 'Plan changes'],
  ['safe', 'Safeguards'],
  ['bench', 'AI comparison'],
]);
function groupName(id) {
  const prefix = id.split('-')[0];
  return groups.get(prefix) ?? (prefix.charAt(0).toUpperCase() + prefix.slice(1) || 'Other');
}
const duration = (ms) =>
  ms >= 60000
    ? Math.floor(ms / 60000) + 'm ' + Math.floor((ms % 60000) / 1000) + 's'
    : ms >= 1000
      ? (ms / 1000).toFixed(1) + 's'
      : Math.round(ms) + 'ms';
const timestamp = (iso) =>
  Number.isFinite(Date.parse(iso))
    ? '<time datetime="' +
      escape(iso) +
      '">' +
      new Date(iso).toISOString().slice(0, 19).replace('T', ' ') +
      ' UTC</time>'
    : '';
const result = (failed) =>
  failed ? '<span class="badge bad">Failed</span>' : '<span class="badge good">Passed</span>';

function turnView(turn) {
  const messages = turn.sent
    .map((text) => '<p class="reply"><b>Assistant</b>' + escape(text) + '</p>')
    .join('');
  const state = turn.state.length
    ? '<div class="plan"><b>Plan</b>' + turn.state.map(escape).join('<br>') + '</div>'
    : '';
  return `<li>
    <div class="who"><strong>${escape(turn.actor)}</strong> ${timestamp(turn.at)}</div>
    <p class="input">${escape(turn.text)}</p>
    <div class="action${turn.expected === turn.actual ? '' : ' bad'}">
      <span>Expected <b>${escape(turn.expected)}</b></span>
      <span>Actual <b>${escape(turn.actual)}</b></span>
    </div>${messages}${state}</li>`;
}

function caseView(spec, i) {
  const group = groupName(spec.id);
  return `<details class="case" data-group="${escape(group)}" data-failed="${!!spec.failure}"${i === 0 && spec.failure ? ' open' : ''}>
    <summary>${result(spec.failure)}<strong>${escape(spec.title)}</strong>
      <span class="group">${escape(group)}</span>
      <span class="turns">${spec.turns.length} ${spec.turns.length === 1 ? 'turn' : 'turns'}</span>
    </summary>
    <div class="expanded"><code>${escape(spec.id)}</code>
      <p class="why">${escape(spec.why)}</p>
      ${spec.failure ? '<pre class="bad">' + escape(spec.failure) + '</pre>' : ''}
      <ol>${spec.turns.map(turnView).join('')}</ol>
    </div>
  </details>`;
}

function suiteView(suite) {
  const failed = suite.status === 'failed';
  const count = Number.isFinite(suite.passed) ? suite.passed + ' passed' : '';
  const failedCount = Number.isFinite(suite.failed) && suite.failed > 0 ? suite.failed + ' failed' : '';
  return `<li><div>${result(failed)}<strong>${escape(suite.name)}</strong>
    <span>${[count, failedCount, duration(suite.ms)].filter(Boolean).join(' · ')}</span></div>
    ${suite.detail ? '<pre' + (failed ? ' class="bad"' : '') + '>' + escape(suite.detail) + '</pre>' : ''}</li>`;
}

export function renderReport(report) {
  const cases = [...report.cases].sort(
    (a, b) => Number(!!b.failure) - Number(!!a.failure) || groupName(a.id).localeCompare(groupName(b.id)),
  );
  const suites = [...report.suites].sort(
    (a, b) => Number(b.status === 'failed') - Number(a.status === 'failed'),
  );
  const failed = cases.filter((c) => c.failure).length;
  const suiteFailures = suites.filter((s) => s.status === 'failed').length;
  const running = report.status === 'running';
  const needsReview = failed || suiteFailures || report.status === 'failed';
  const title = running ? 'Checks in progress' : needsReview ? 'Checks need attention' : 'All checks passed';
  const totals = new Map();
  let turns = 0,
    replies = 0;
  for (const c of cases) {
    const group = groupName(c.id);
    totals.set(group, (totals.get(group) ?? 0) + 1);
    turns += c.turns.length;
    for (const t of c.turns) replies += t.sent.length;
  }
  const options = [...totals]
    .map(([group, n]) => '<option value="' + escape(group) + '">' + escape(group) + ' (' + n + ')</option>')
    .join('');
  const elapsed = Date.parse(report.finishedAt) - Date.parse(report.startedAt);
  const suiteText = suiteFailures ? suiteFailures + ' failed' : suites.length + ' passed';
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src ${nonceHash(script)}; style-src ${nonceHash(styles)}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>IGbot · ${title}</title>
<style>${styles}</style></head><body><main>
<header><div><b>IGbot</b> <span>Test report</span></div><code>${escape(report.version?.slice(0, 12))}</code></header>
<section aria-label="Run overview">
  <h1><span class="signal ${running ? 'busy' : needsReview ? 'bad' : 'good'}" aria-hidden="true">${running ? '…' : needsReview ? '!' : '✓'}</span>${title}</h1>
  <div class="meta">${running ? 'Started' : 'Finished'} ${timestamp(running ? report.startedAt : report.finishedAt)}${!running && elapsed >= 0 ? ' · ' + duration(elapsed) : ''}</div>
  <dl>
    <div><dt>Scenarios passed</dt><dd>${cases.length - failed}<small> / ${cases.length}</small></dd></div>
    <div><dt>Scenarios failed</dt><dd${failed ? ' class="error"' : ''}>${failed}</dd></div>
    <div><dt>Test messages</dt><dd>${turns}</dd></div>
    <div><dt>Bot replies</dt><dd>${replies}</dd></div>
  </dl>
  ${report.scale ? `<p><a href="./scale.html">Explore ${Number(report.scale.total).toLocaleString('en-US')} additional conversations</a> · ${Number(report.scale.turns).toLocaleString('en-US')} turns</p>` : ''}
  ${suites.length ? `<details class="suites"${suiteFailures ? ' open' : ''}><summary><strong>Test suites</strong><span class="${suiteFailures ? 'error' : ''}">${suiteText}</span></summary><ul>${suites.map(suiteView).join('')}</ul></details>` : ''}
</section>
<section aria-labelledby="list-title">
  <h2 id="list-title">Conversations</h2>
  <p class="subtitle">Simulated DMs only. Open a scenario to compare expected and actual replies.</p>
  ${
    cases.length
      ? `<div class="controls" hidden>
    <input type="search" id="search" aria-label="Search scenarios and messages" placeholder="Search scenarios and messages">
    <select id="group" aria-label="Scenario group"><option value="">All groups</option>${options}</select>
    <label><input type="checkbox" id="failed"> Failed only</label>
  </div>
  <div class="summary" hidden><span id="matches" role="status"></span><button type="button" id="clear">Reset filters</button></div>
  <div id="cases">${cases.map(caseView).join('')}</div>`
      : '<p>' + (running ? 'Waiting for simulation results.' : 'No simulation results recorded.') + '</p>'
  }
</section>
</main><script>${script}</script></body></html>`;
}

const script = `
const byId = id => document.getElementById(id);
document.querySelectorAll('time').forEach(node => {
  node.textContent = new Date(node.dateTime).toLocaleString('en-US', {year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'});
});
if (byId('cases')) {
  const rows = Array.from(document.querySelectorAll('.case'),node => [node,node.textContent.toLowerCase()]);
  const search = byId('search'), group = byId('group'), failed = byId('failed');
  function filter() {
    let count = 0;
    const query = search.value.trim().toLowerCase();
    for (const [row,text] of rows) {
      row.hidden = (failed.checked && row.dataset.failed !== 'true') ||
        (group.value && row.dataset.group !== group.value) || !text.includes(query);
      if (!row.hidden) count++;
    }
    byId('matches').textContent = count ? 'Showing ' + count + ' of ' + rows.length : 'No matches';
    byId('clear').disabled = !(query || group.value || failed.checked);
  }
  search.addEventListener('input',filter);
  group.addEventListener('change',filter);
  failed.addEventListener('change',filter);
  byId('clear').addEventListener('click',()=>{
    search.value = group.value = '';
    failed.checked = false;
    filter();
    search.focus();
  });
  document.querySelectorAll('.controls,.summary').forEach(node=>node.hidden=false);
  filter();
}
`;

const styles = `
*{box-sizing:border-box}
[hidden]{display:none!important}
:root{--line:#e2dcd6;--mute:#6a625d;--tint:#f5efe9;--ink:#2a2422;--sheet:#fff;--page:#fcfaf7;--reply:#f2efff;--focus:#6943b9;--red:#a91e35;--pink:#ffebee;--green:#156045;--mint:#e1f5ec}
body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{width:min(960px,92%);margin:0 auto 80px}
header,.who,.controls,.summary,.suites li>div,summary,.action,h1{display:flex;align-items:center;gap:14px}
header,.summary{justify-content:space-between}
header{padding:24px 0;border-bottom:1px solid var(--line)}
header b{font-size:22px;letter-spacing:-1px;margin-right:10px;color:var(--ink)}
header,.subtitle,.meta,.who,.plan,.action,.summary,code,.group,.turns,.suites li span:last-child{color:var(--mute)}
code,pre{font:13px/1.6 ui-monospace,Menlo,monospace}
section{margin-top:36px}
h1,h2{font-family:Georgia,serif;font-weight:400;letter-spacing:-.045em;line-height:1.12;margin:0}
h1{font-size:clamp(32px,5.7vw,54px)}
h2{font-size:32px}
.signal{font:600 .55em/1 system-ui;display:grid;place-items:center;border-radius:50%;width:1.5em;height:1.5em;flex:none}
.busy{background:var(--reply);color:var(--focus)}
.meta,.subtitle{margin:8px 0 18px;font-size:14px}
dl,details,.controls input[type=search],select{background:var(--sheet);border-radius:15px;border:1px solid var(--line)}
dl{display:grid;grid-template-columns:repeat(4,1fr);padding:20px 0;margin:0 0 12px}
dl div{padding:0 20px}
dl div+div{border-left:1px solid var(--line)}
dt,small{font-size:14px;color:var(--mute)}
dd{margin:4px 0 0;font-size:32px;font-weight:560;line-height:1.25;letter-spacing:-1px;font-variant-numeric:tabular-nums}
small{font-size:19px;letter-spacing:-.04em}
summary{list-style:none;cursor:pointer;min-height:56px;padding:14px 18px}
summary::-webkit-details-marker{display:none}
summary:after{content:"";border:solid var(--mute);border-width:0 1.5px 1.5px 0;transform:rotate(45deg);width:7px;height:7px;flex:none;margin:0 3px 4px 4px}
details[open]>summary:after{transform:rotate(225deg);margin-block:4px 0}
details[open]>summary{border-bottom:1px solid var(--line)}
details{margin-bottom:8px}
summary strong,.suites li strong{flex:1;min-width:0;font-weight:600}
summary:hover strong{color:var(--focus)}
ul,ol{list-style:none;padding:0;margin:0}
.suites li{padding:12px 18px}
.suites li+li,ol li+li{border-top:1px solid var(--line)}
.badge{border-radius:100px;display:inline-block;padding:4px 10px;min-width:66px;font-size:13px;font-weight:600;text-align:center}
.bad,.error{color:var(--red)}
.bad{background:var(--pink)}
.good{background:var(--mint);color:var(--green)}
.controls{gap:10px}
button,input,select{font:inherit;color:inherit;min-height:44px}
.controls input[type=search],select{padding:10px 13px;border-radius:11px;min-width:0;font-size:16px}
input[type=search]{flex:1}
input::placeholder{color:var(--mute)}
label,button,select,input[type=checkbox]{cursor:pointer}
label{display:flex;align-items:center;gap:6px;padding:0 8px}
input[type=checkbox]{accent-color:var(--focus);width:18px;margin:0}
button{background:transparent;color:var(--focus);font-size:14px;font-weight:600;border:0;padding:0 2px}
button:disabled{color:var(--mute);opacity:.65;cursor:default}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.summary,.group,.turns,.who,.plan,.action,.suites li span:last-child{font-size:13px}
.turns{width:50px;text-align:right}
.expanded{padding:16px 20px 0}
.why{margin:6px 0 18px}
pre{white-space:pre-wrap;padding:12px;border-radius:10px;max-height:18em;overflow:auto}
ol li{padding:16px 0}
.who,.action{flex-wrap:wrap;gap:4px 16px}
.who strong{color:var(--ink);text-transform:capitalize}
.action.bad{padding:4px 8px;border-radius:6px}
.action b,.plan b{font-weight:600}
.action:not(.bad) b{color:var(--ink)}
.input,.reply{margin:8px 0;white-space:pre-wrap;unicode-bidi:plaintext;border-radius:12px;background:var(--tint);width:fit-content;padding:10px 14px;max-width:min(100%,580px)}
.reply{background:var(--reply);margin-left:auto}
.reply b{display:block;margin-bottom:3px;font-size:13px;color:var(--focus)}
.plan{margin-top:10px}
.plan b{margin-right:8px}
@media(max-width:680px){
  main{width:calc(100% - 28px)}
  header{padding:16px 0;font-size:13px}header b{font-size:19px;margin-right:6px}
  section{margin-top:26px}
  h1{gap:9px}
  dl{grid-template-columns:1fr 1fr;gap:18px 0;padding:15px 0}
  dl div{padding:0 12px}
  dl div:nth-child(3){border:0}
  dt{font-size:13px}
  dd{font-size:27px}
  .controls{flex-wrap:wrap;gap:6px}
  .controls input[type=search]{flex-basis:100%}
  select{flex:1}
  label{padding:0;font-size:14px}
  .case summary{display:grid;grid-template-columns:1fr auto auto;gap:6px 8px;padding:12px 14px}
  .case summary strong{grid-column:1/3;grid-row:2}
  .badge{min-width:0;font-size:12px;justify-self:start;padding:2px 8px}
  .case summary:after{grid-column:3;grid-row:1/3}
  .group,.turns{grid-column:2;grid-row:1;text-align:right}
  .turns{display:none}
  .suites li>div{flex-wrap:wrap;gap:6px}
  .suites li span:last-child{width:100%}
  .expanded,.suites li{padding-inline:14px}
}
@media(prefers-color-scheme:dark){
  :root{color-scheme:dark;--line:#433f40;--mute:#bfb4aa;--tint:#3a3331;--ink:#f9f3ea;--sheet:#252324;--page:#1d1b1b;--reply:#382e50;--focus:#c6adff;--red:#ff9caf;--pink:#4b242e;--green:#97dfbe;--mint:#173d31}
}
`;
