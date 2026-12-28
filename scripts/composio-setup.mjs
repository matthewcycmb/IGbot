import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { linkTools } from './link-tools.mjs';

const names = ['gmail', 'googlecalendar', 'googletasks'];
const labels = ['Gmail drafts', 'Google Calendar', 'Google Tasks'];
const random = () => randomBytes(32).toString('hex');

function page(nonce) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect Composio · IGbot</title>
<script nonce="${nonce}">const token=location.hash.slice(1);history.replaceState(null,'','/');</script>
<style nonce="${nonce}">
*{box-sizing:border-box} body{margin:0;background:#f4f2ee;color:#272321;font:16px/1.55 system-ui;min-height:100svh;display:grid;place-items:center;padding:20px}
main{background:#fffefa;border:1px solid #ddd7cd;box-shadow:0 14px 60px #51342a0b;width:min(100%,510px);padding:clamp(22px,5vw,40px);border-radius:24px}
header{display:flex;align-items:center;justify-content:space-between}strong{font-size:20px;letter-spacing:-.8px}small{font-size:12px;color:#33594b;background:#ecf4ec;border-radius:18px;padding:5px 12px}
h1{font:500 36px/1.1 Georgia,serif;letter-spacing:-1.2px;margin:28px 0 12px}
p,footer{color:#675e58;font-size:14px;margin:0 0 20px}label{display:flex;align-items:center;gap:10px;padding:12px 0;border-bottom:1px solid #ece7df;font-size:15px}
input{accent-color:#854027;width:18px;height:18px;margin:0}input[type=password]{width:100%;height:48px;padding:0 14px;border:1px solid #cfc6bc;border-radius:10px;font-size:16px;background:white}
output{font-size:13px;color:#74432f;margin-left:auto}button{width:100%;border:0;background:#782e1e;color:white;padding:14px;font:600 16px system-ui;border-radius:12px;margin:22px 0 12px;cursor:pointer}
button:disabled{opacity:.55;cursor:wait}footer{font-size:13px;margin:0}#notice{color:#6f3527;margin:0 0 10px}fieldset{border:0;margin:0;padding:0;min-width:0}
</style></head><body><main><header><strong>IGbot</strong><small>Private setup · This Mac</small></header>
<h1>Connect Composio</h1><p>Choose the services you want to use. You’ll review each Google connection in Chrome.</p>
<form autocomplete="off"><fieldset disabled><div id="entry"><label for="key">Composio project API key</label>
<input type="password" id="key" autocomplete="new-password" maxlength="512" placeholder="Paste your project key" spellcheck="false"></div>
${names.map((name, i) => '<label><input type="checkbox" value="' + name + '" checked>' + labels[i] + '<output id="' + name + '"></output></label>').join('')}
<button>Connect selected services</button></fieldset></form>
<p role="status" id="notice"></p><footer>The key is saved in your private bot settings on this Mac and used only with Composio. Setup closes after 30 minutes. Gmail creates drafts for review.</footer>
</main><script nonce="${nonce}">
const q=s=>document.querySelector(s), form=q('form'), controls=q('fieldset'), notice=q('#notice');
async function update(path,body={}){
 controls.disabled=true;
 try{
  const response=await fetch(path,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store',redirect:'error'});
  if(!response.ok)throw Error();
  const state=await response.json();
  q('#entry').hidden=state.saved;
  q('button').textContent=state.busy?'Connecting…':state.saved?'Check or connect selected services':'Connect selected services';
  notice.textContent=state.notice;
  for(const [name,status] of Object.entries(state.results))q('#'+name).textContent=status;
  if(state.busy)setTimeout(()=>update('/status'),1400);
  else controls.disabled=false;
 }catch{notice.textContent='This setup session is unavailable. Reopen setup from your Mac.'}
}
form.onsubmit=e=>{
 e.preventDefault();
 const names=Array.from(document.querySelectorAll('input:checked'),c=>c.value);
 const key=q('#key').value.trim();
 q('#key').value='';
 if(!names.length){notice.textContent='Choose at least one service.';return}
 update('/connect',{names,key});
};
update('/status');
</script></body></html>`;
}

function read(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.mode & 0o077) throw Error();
  return readFileSync(file, 'utf8');
}
function save(file, previous, key) {
  const entry = /^[ \t]*(?:export[ \t]+)?COMPOSIO_API_KEY[ \t]*=.*$/gm;
  const value = 'COMPOSIO_API_KEY=' + key;
  const next = entry.test(previous) ? previous.replace(entry, value) : previous + '\n' + value + '\n';
  if (parseEnv(next).COMPOSIO_API_KEY !== key) throw Error();
  const temp = file + '.' + random();
  writeFileSync(temp, next, { mode: 0o600, flag: 'wx' });
  try {
    if (read(file) !== previous) throw Error();
    renameSync(temp, file);
  } catch {
    unlinkSync(temp);
    throw Error();
  }
}

export function createSetup(file = resolve('.local/bot.env'), link = linkTools) {
  const token = random(),
    expires = Date.now() + 1800000;
  const state = { busy: false, notice: '', results: {}, saved: !!parseEnv(read(file)).COMPOSIO_API_KEY };
  async function connect(key, chosen) {
    try {
      const previous = read(file);
      const existing = parseEnv(previous).COMPOSIO_API_KEY;
      if (existing && key && existing !== key) {
        state.notice = 'A different key is already saved. Update it privately in your bot settings.';
        return;
      }
      const secret = existing || key;
      if (!secret || !/^[a-zA-Z0-9._~+=/-]{1,512}$/.test(secret)) throw Error();
      const response = await fetch('https://backend.composio.dev/api/v3.1/auth_configs?limit=1', {
        headers: { 'x-api-key': secret },
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok || !Array.isArray((await response.json()).items)) throw Error();
      if (!existing) save(file, previous, secret);
      state.saved = true;
      state.notice = 'Review each authorization tab in Chrome, then come back here.';
      for (const name of chosen) {
        if (Date.now() >= expires) return;
        state.results[name] = 'Checking…';
        const [result] = await link([name], { file, env: { COMPOSIO_API_KEY: secret } });
        state.results[name] = result?.ok ? 'Connected' : 'Check access';
      }
      state.notice = chosen.every((name) => state.results[name] === 'Connected')
        ? 'Connections verified. IGbot will pick them up automatically.'
        : 'Check Google consent and project permissions, then try the remaining services.';
    } catch {
      state.notice = 'Couldn’t verify access. Check your Composio key and project permissions.';
    } finally {
      state.busy = false;
    }
  }
  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 10000, maxHeaderSize: 4096 },
    async (req, res) => {
      const host = '127.0.0.1:' + server.address().port;
      const nonce = random();
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'nonce-" +
          nonce +
          "'; script-src 'nonce-" +
          nonce +
          "'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
      const reject = () => res.writeHead(403).end();
      try {
        if (req.headers.host !== host || Date.now() >= expires) return reject();
        if (req.method === 'GET' && req.url === '/')
          return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page(nonce));
        if (
          req.method !== 'POST' ||
          !['/connect', '/status'].includes(req.url) ||
          req.headers.origin !== 'http://' + host ||
          req.headers.authorization !== 'Bearer ' + token ||
          req.headers['content-type'] !== 'application/json'
        )
          return reject();
        let data = '';
        for await (const chunk of req) {
          data += chunk;
          if (data.length > 2048) return reject();
        }
        if (req.url === '/connect') {
          const { names: chosen, key } = JSON.parse(data);
          if (
            state.busy ||
            typeof key !== 'string' ||
            !Array.isArray(chosen) ||
            !chosen.length ||
            !chosen.every((n) => names.includes(n))
          )
            return reject();
          state.busy = true;
          state.notice = 'Checking your project key…';
          void connect(key, [...new Set(chosen)]);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(state));
      } catch {
        reject();
      }
    },
  );
  return { server, token };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { server, token } = createSetup();
    server.on('error', () => {
      console.error('Setup unavailable.');
      process.exitCode = 1;
    });
    server.listen(0, '127.0.0.1', () => {
      const url = 'http://127.0.0.1:' + server.address().port + '/#' + token;
      const result = spawnSync('/usr/bin/osascript', ['-'], {
        input: 'tell application "Google Chrome" to open location ' + JSON.stringify(url),
        env: { HOME: process.env.HOME },
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      if (result.status !== 0) {
        server.close();
        console.error('Chrome could not open setup.');
        process.exitCode = 1;
        return;
      }
      console.log('Private Composio setup opened in Chrome for 30 minutes.');
      setTimeout(() => process.exit(0), 1800000).unref();
    });
  } catch {
    console.error('Check the private bot settings file.');
    process.exitCode = 1;
  }
}
