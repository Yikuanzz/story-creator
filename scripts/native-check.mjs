// Windows-only interactive acceptance test. Requires Node 24 and a built console executable.
// Starts only its own application with a new, isolated data directory.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const exe = path.resolve(process.argv[2] || '.tmp/bin/workbench-dev.exe');
const bundled = process.argv.includes('--bundled');
const dir = path.join(root, '.tmp', 'native-acceptance-' + Date.now());
await mkdir(dir, { recursive: true });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}
const port = await freePort();
const debug = await freePort();
const origin = 'http://127.0.0.1:' + port;
let child, socket;
const results = [];
async function until(fn, description, timeout = 30000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const value = await fn(); if (value) return value; } catch (e) { last = e; }
    await pause(200);
  }
  throw new Error(description + ' timed out' + (last ? ': ' + last.message : ''));
}
async function start() {
  child = spawn(exe, [...(bundled ? [] : ['-dev']), '-data', dir, '-listen', '127.0.0.1:' + port], {
    env: { ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + debug + ' --remote-debugging-address=127.0.0.1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', b => process.stdout.write(b));
  child.stderr.on('data', b => process.stderr.write(b));
  const target = await until(async () => {
    const response = await fetch('http://127.0.0.1:' + debug + '/json/list');
    const list = await response.json();
    return list.find(t => t.url === origin + '/' && t.webSocketDebuggerUrl);
  }, 'MyGo WebView');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  await until(() => evaluate(`Boolean(document.querySelector('textarea.editor') && window.workbenchFlush)`), 'editor readiness');
}
let seq = 0;
const pending = new Map();
function command(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout')); }, 8000);
    pending.set(id, message => {
      clearTimeout(timer);
      if (message.error || message.result?.exceptionDetails) reject(new Error(JSON.stringify(message.error || message.result.exceptionDetails)));
      else resolve(message.result);
    });
    socket.addEventListener('message', onMessage);
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return result?.result?.value;
}
function onMessage(event) {
  const message = JSON.parse(event.data);
  if (!message.id) return;
  const callback = pending.get(message.id);
  if (callback) { pending.delete(message.id); callback(message); }
  socket.removeEventListener('message', onMessage);
}
async function enter(text) {
  const result = await evaluate(`(() => {
    const e = document.querySelector('textarea.editor');
    if (!e) return false;
    e.focus(); e.setSelectionRange(e.value.length, e.value.length);
    return document.execCommand('insertText', false, ${JSON.stringify(text)});
  })()`);
  if (!result) throw new Error('Text input failed');
}
async function exited() {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => child.once('exit', resolve));
}
async function waitForExit() {
  let timer;
  try {
    await Promise.race([exited(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Native close timed out')), 25000);
    })]);
  } finally { clearTimeout(timer); }
}
async function inspect(expected) {
  return until(async () => {
    const value = await evaluate(`document.querySelector('textarea.editor')?.value`);
    return value === expected;
  }, 'restored text');
}
try {
  await start();
  if (!(await stat(path.join(dir, 'WebViewHost', 'Feiye', 'WebView2'))).isDirectory()) throw new Error('Workspace WebView profile missing');
  results.push('WebView profile directory is inside the isolated workspace.');
  const mime = await evaluate(`fetch('/ai-core.mjs').then(r => r.headers.get('content-type'))`);
  if (!/^(text|application)\/javascript/i.test(mime || '')) throw new Error('Invalid module MIME: ' + mime);
  results.push('WebView loaded JavaScript modules with a valid MIME type.');
  await enter('隔离验收第一句。');
  if (!await evaluate('window.workbenchFlush()')) throw new Error('Save failed');
  results.push('MyGo visible editor accepted Chinese input and saved.');
  socket.close();
  child.kill('SIGKILL');
  await exited();
  results.push('Test process forcibly terminated after confirmed save.');
  await pause(1200);
  await start();
  await inspect('隔离验收第一句。');
  results.push('Restart recovered the last saved text.');
  await command('Network.enable');
  await command('Network.setBlockedURLs', { urls: [origin + '/api/books/*'] });
  await enter('未保存缓冲。');
  await until(() => evaluate(`Object.entries(localStorage).some(([k,v]) =>
    k.startsWith('frontispiece:buffer:') && v.includes('未保存缓冲。'))`), 'local recovery buffer');
  socket.close();
  child.kill('SIGKILL');
  await exited();
  await pause(1200);
  await start();
  await inspect('隔离验收第一句。未保存缓冲。');
  if (!await evaluate('window.workbenchFlush()')) throw new Error('Recovered buffer did not save');
  results.push('Restart recovered an unsaved local buffer from the isolated WebView profile.');
  const profile = await evaluate(`fetch('/api/ai/profiles', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({name:'隔离本机模型',baseUrl:'http://127.0.0.1:1/v1',model:'test-only',kind:'local'})
  }).then(r => r.json())`);
  if (!profile.profiles?.some(p => p.name === '隔离本机模型')) throw new Error('Profile save failed');
  results.push('WebView saved a local model profile without a credential.');
  const output = path.join(dir, '隔离导出.md');
  await evaluate(`void (window.__exportResult = null, fetch('/api/export', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({filename:'隔离导出.md',format:'md',content:'# 第一章\\n\\n隔离验收第一句。\\n'})
  }).then(r => r.json()).then(r => window.__exportResult = r))`);
  const dialog = spawn('pwsh.exe', ['-NoProfile', '-STA', '-File',
    path.join(root, 'scripts', 'accept-save-dialog.ps1'), '-ProcessId', String(child.pid), '-Path', output],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  let dialogError = '';
  dialog.stderr.on('data', b => dialogError += b);
  const dialogStatus = await new Promise(resolve => dialog.once('exit', resolve));
  if (dialogStatus !== 0) {
    let response;
    try { response = await evaluate('window.__exportResult'); } catch { /* Dialog may block the page. */ }
    throw new Error('Save dialog automation failed: ' + dialogError + ' response=' + JSON.stringify(response));
  }
  await until(() => evaluate('window.__exportResult?.saved === true'), 'native export');
  if (await readFile(output, 'utf8') !== '# 第一章\n\n隔离验收第一句。\n') throw new Error('Export content mismatch');
  results.push('Windows save dialog wrote the exact UTF-8 Markdown content.');
  await enter('关闭前追加一句。');
  // Close only the window belonging to the process we launched.
  const close = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    `$p = Get-Process -Id ${child.pid} -ErrorAction Stop; if (-not $p.CloseMainWindow()) { exit 1 }`], { encoding: 'utf8' });
  if (close.status !== 0) throw new Error('Window close request failed: ' + close.stderr);
  await waitForExit();
  socket.close();
  results.push('Native close completed after pending edits were flushed.');
  await pause(1200);
  await start();
  await inspect('隔离验收第一句。未保存缓冲。关闭前追加一句。');
  const settings = await evaluate(`fetch('/api/ai/settings').then(r => r.json())`);
  if (!settings.profiles?.some(p => p.name === '隔离本机模型')) throw new Error('Profile did not persist');
  results.push('Restart retained the isolated model profile.');
  results.push('Second restart recovered the text entered immediately before closing.');
  socket.close();
  const closeAgain = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    `$p = Get-Process -Id ${child.pid} -ErrorAction Stop; if (-not $p.CloseMainWindow()) { exit 1 }`], { encoding: 'utf8' });
  if (closeAgain.status !== 0) throw new Error('Final window close request failed');
  await waitForExit();
  await writeFile(path.join(dir, 'results.txt'), results.join('\n') + '\nPASS\n');
  console.log(results.join('\n') + '\nPASS\nEvidence: ' + dir);
} catch (error) {
  console.error(error);
  await writeFile(path.join(dir, 'results.txt'), results.join('\n') + '\nFAIL: ' + error.message + '\n');
  process.exitCode = 1;
} finally {
  socket?.close();
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}
