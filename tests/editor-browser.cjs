// 使用独立的 Chrome 配置和 DevTools 管道，无需安装浏览器测试依赖。
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const url = process.argv[2];
if (!url || !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(url)) {
  console.error('用法：node tests/editor-browser.cjs http://127.0.0.1:18743');
  process.exit(1);
}
const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
].find(p=>fs.existsSync(p));
if(!chrome) throw Error('请通过 CHROME_PATH 指定 Chrome 或 Edge 可执行文件。');
const base=path.resolve('.tmp');fs.mkdirSync(base,{recursive:true});
const profile=fs.mkdtempSync(path.join(base,'editor-browser-profile-'));
const results=path.join(base,'editor-e2e-results');fs.mkdirSync(results,{recursive:true});
const child=spawn(chrome,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check',
  '--remote-debugging-pipe','--user-data-dir='+profile,'about:blank'],
  {stdio:['ignore','ignore','pipe','pipe','pipe'],windowsHide:true});
let sequence=0, incoming='', session, stderr='';const pending=new Map();
child.stderr.on('data',b=>{stderr=(stderr+b.toString()).slice(-3000);});
child.stdio[4].on('data',data=>{
  incoming+=data.toString();let i;
  while((i=incoming.indexOf('\0'))>=0) {
    const raw=incoming.slice(0,i);incoming=incoming.slice(i+1);
    if(!raw)continue;const msg=JSON.parse(raw), p=pending.get(msg.id);
    if(msg.method==='Runtime.exceptionThrown') console.error('页面异常：',msg.params.exceptionDetails.exception?.description||msg.params.exceptionDetails.text);
    if(p){pending.delete(msg.id);clearTimeout(p.timer);msg.error?p.reject(Error(msg.error.message)):p.resolve(msg.result);}
  }
});
child.on('exit',code=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('浏览器退出 '+code+' '+stderr));}pending.clear();});
function cdp(method,params={},browser=false) {
  const id=++sequence;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP 超时 '+method+' '+stderr));},15000);
    pending.set(id,{resolve,reject,timer});
    child.stdio[3].write(JSON.stringify({id,method,params,...(!browser&&session?{sessionId:session}:{})})+'\0');
  });
}
async function evaluate(expression) {
  const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
  if(r.exceptionDetails) throw Error(r.exceptionDetails.text+': '+(r.exceptionDetails.exception?.description||''));
  return r.result.value;
}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(expression) {
  const end=Date.now()+15000;
  while(Date.now()<end) {try {if(await evaluate(expression))return;}catch{} await delay(100);}
  throw Error('等待超时 '+expression);
}
const q=s=>'document.querySelector('+JSON.stringify(s.replace(/^dialog(?= |$)/,'dialog[open]'))+')';
async function click(s) {await wait('!!'+q(s));await evaluate(q(s)+'.click()');}
async function fill(s,text) {
  await wait('!!'+q(s));
  await evaluate('{const e='+q(s)+';e.focus();e.select();}');
  await cdp('Input.insertText',{text});
}
async function select(s,start,end=start) {
  await evaluate('{const e='+q(s)+';e.focus();e.setSelectionRange('+start+','+end+');e.dispatchEvent(new Event("keyup"));}');
}
async function saved() {await wait(q('.save-state')+'?.textContent.includes("已保存")');}
async function create(name) {
  await click('.book-switch');await click('dialog [data-dialog-action="new"]');
  await fill('dialog input',name);await click('dialog [data-dialog-action="save"]');
  await wait('!'+q('dialog'));await saved();
}
async function screenshot(name) {
  const r=await cdp('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(path.join(results,name),Buffer.from(r.data,'base64'));
}
async function main() {
  const t=await cdp('Target.createTarget',{url:'about:blank'},true);
  session=(await cdp('Target.attachToTarget',{targetId:t.targetId,flatten:true},true)).sessionId;
  await cdp('Page.enable');await cdp('Runtime.enable');
  await cdp('Emulation.setDeviceMetricsOverride',{width:1366,height:768,deviceScaleFactor:1,mobile:false});
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:results},true);
  await cdp('Page.navigate',{url});await wait('!!'+q('.editor'));await delay(800);
  const stamp=Date.now();await create('编辑器测试甲 '+stamp);
  await screenshot('empty.png');
  assert.equal(await evaluate(q('.empty-illustration')+'.hidden'),false);
  const draft='雨落在窗台。\n\n她打开门。\n\n灯亮了。';
  await fill('.editor',draft);await saved();
  assert.equal(await evaluate(q('.empty-illustration')+'.hidden'),true);
  // 组合期间让保存计时器运行，检查同一编辑器仍持有焦点。
  await select('.editor',draft.length);
  await cdp('Input.imeSetComposition',{text:'她',selectionStart:1,selectionEnd:1});
  await delay(1000);
  assert.equal(await evaluate('document.activeElement === '+q('.editor')),true);
  await cdp('Input.insertText',{text:'她'});await saved();
  assert.equal(await evaluate(q('.editor')+'.value'),draft+'她');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'z',code:'KeyZ',modifiers:2,windowsVirtualKeyCode:90});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'z',code:'KeyZ',modifiers:2,windowsVirtualKeyCode:90});
  assert.equal(await evaluate(q('.editor')+'.value'),draft);
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'z',code:'KeyZ',modifiers:10,windowsVirtualKeyCode:90});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'z',code:'KeyZ',modifiers:10,windowsVirtualKeyCode:90});
  assert.equal(await evaluate(q('.editor')+'.value'),draft+'她');
  await select('.editor',8);await click('[data-editor-action="split"]');
  await click('.nav [data-editor-action="chapters"]');
  assert.equal(await evaluate('document.querySelectorAll(".chapter-row").length'),3);
  await click('[data-editor-action="moveCut"]');
  await select('dialog textarea',9);await click('dialog [data-dialog-action="save"]');
  await click('[data-editor-action="undoCut"]');
  await click('[data-editor-action="editChapter"]');
  await fill('.editor','雨落在旧窗台。');await click('[data-editor-action="snapshot"]');
  await fill('dialog input','第一稿');await click('dialog [data-dialog-action="save"]');
  await fill('.editor','雨轻轻落在旧窗台。');await click('[data-editor-action="snapshot"]');
  await fill('dialog input','第二稿');await click('dialog [data-dialog-action="save"]');
  await click('[data-editor-action="compare"]');assert.match(await evaluate(q('.diff-result')+'.innerText'),/变化/);
  await click('dialog [data-dialog-action="close"]');
  await click('[data-editor-action="versions"]');await click('dialog [data-op="select"]');
  await click('dialog [data-dialog-action="close"]');await saved();
  await click('.nav [data-editor-action="chapters"]');await click('[data-editor-action="export"]');
  assert.match(await evaluate(q('dialog .preview')+'.textContent'),/雨落在旧窗台。/);
  await click('dialog [data-dialog-action="save"]');await delay(800);
  const exports=fs.readdirSync(results).filter(x=>x.endsWith('.txt')&&x.includes(String(stamp)));
  assert.equal(exports.length,1);assert.match(fs.readFileSync(path.join(results,exports[0]),'utf8'),/雨落在旧窗台。/);
  await click('[data-editor-action="moveCut"]');await select('dialog textarea',10);
  await click('dialog [data-dialog-action="save"]');await click('[data-editor-action="editChapter"]');
  await fill('.editor','移动章界后写下的手改。');
  await click('.nav [data-editor-action="chapters"]');await click('[data-editor-action="undoCut"]');
  await evaluate('Array.from(document.querySelectorAll(\'[data-editor-action="archive"]\')).at(-1).click()');
  await click('dialog [data-op="view"][data-version="working"]');
  assert.match(await evaluate('Array.from(document.querySelectorAll("dialog[open] .preview")).at(-1).textContent'),/移动章界后写下的手改/);
  await click('dialog[open]:last-of-type [data-dialog-action="close"]');
  await click('dialog [data-dialog-action="close"]');
  await click('[data-editor-action="editChapter"]');await select('.editor',3);await saved();
  await create('编辑器测试乙 '+stamp);
  const long='长文粘贴，保留段落。\n'.repeat(1500);
  await fill('.editor',long);await select('.editor',long.length);await saved();
  assert.equal(await evaluate(q('.editor')+'.value.length'),long.length);
  assert.equal(await evaluate('document.activeElement === '+q('.editor')),true);
  await fill('.editor','甲乙丙丁戊己庚辛壬癸');await select('.editor',5);
  await click('[data-editor-action="split"]');
  await fill('.editor','甲乙新壬癸');await click('.nav [data-editor-action="chapters"]');
  await click('[data-editor-action="relinkCut"]');await select('dialog textarea',3);
  await click('dialog [data-dialog-action="save"]');
  await click('.nav [data-editor-action="draft"]');
  await fill('.editor','乙书正文。');await select('.editor',2);await saved();
  await click('.book-switch');
  await wait('document.querySelectorAll("[data-book-id]").length>0');
  await evaluate('Array.from(document.querySelectorAll("[data-book-id]")).find(e=>e.parentElement.innerText.includes("编辑器测试甲 '+stamp+'")).click()');
  await wait('!'+q('dialog'));await wait('!!'+q('.editor'));
  assert.equal(await evaluate(q('.editor')+'.value'),'雨轻轻落在旧窗台。');
  assert.equal(await evaluate(q('.editor')+'.selectionStart'),3);
  // 模拟本地保存失败，确认另存和重试均可用。
  await evaluate('{const original=window.fetch.bind(window);window.__restoreFetch=()=>window.fetch=original;window.fetch=(u,o)=>String(u).startsWith("/api/books/")&&o?.method==="PUT"?Promise.resolve(new Response(JSON.stringify({error:"模拟磁盘失败"}),{status:503,headers:{"Content-Type":"application/json"}})):original(u,o);}');
  await fill('.editor','失败时保留的最后一句。');await wait(q('.save-state')+'?.textContent.includes("保存失败")');
  assert.equal(await evaluate(q('.editor')+'.value'),'失败时保留的最后一句。');
  await click('[data-editor-action="rescue"]');await delay(800);
  await evaluate('window.__restoreFetch()');await click('[data-editor-action="retry"]');await saved();
  await cdp('Page.reload');await wait(q('.editor')+'?.value === "失败时保留的最后一句。"');
  try {await cdp('Page.bringToFront');await screenshot('restored.png');}
  catch(e){console.warn('重开截图未保存，正文断言已通过。',e.message);}
  console.log('通过：空稿、中文组合与撤销重做、分章移动撤销、版本比较与导出、切书光标、失败另存重试和重开。');
  console.log('证据：'+results);
}
main().catch(async e=>{
  console.error(e);process.exitCode=1;
  try{console.error('页面状态：',await evaluate('document.body.innerText.slice(0,2500)'));await screenshot('failure.png');}catch{}
}).finally(async()=>{
  try{await cdp('Browser.close',{},true);}catch{}
  await delay(500);
  if(child.exitCode===null)child.kill();
  // 仅删除本次创建的独立配置目录。
  if(path.dirname(profile)===base && path.basename(profile).startsWith('editor-browser-profile-')) {
    try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200});}catch{}
  }
});
