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
async function keyPress(key, windowsVirtualKeyCode, modifiers=0) {
  for (const type of ['keyDown','keyUp']) await cdp('Input.dispatchKeyEvent',{type,key,windowsVirtualKeyCode,modifiers});
}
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
  await evaluate(`{
    const original = window.fetch.bind(window);
    window.fetch = (url, options) => {
      if (url !== '/api/ai/discover') return original(url, options);
      const request = JSON.parse(options.body);
      if (request.baseUrl.endsWith('/slow')) return new Promise(resolve=>{
        window.finishRequest = () => resolve(Response.json({models:['stale']}));
      });
      if (request.baseUrl.endsWith('/bad')) return Promise.resolve(Response.json({error:'列表读取失败'},{status:502}));
      return Promise.resolve(Response.json(request.operation === 'models'
        ? {models:['alpha','beta',...Array.from({length:195},(_,i)=>'example-model-'+i)], elapsedMs:12} : {elapsedMs:18}));
    };
  }`);
  await click('[data-editor-action="models"]');
  await click('.model-section-head [data-ai="profile-new"]');
  await evaluate(`{
    const preset = ${q('dialog select[name="preset"]')};
    preset.value = 'ollama';
    preset.dispatchEvent(new Event('change'));
  }`);
  assert.equal(await evaluate(q('dialog input[name="baseUrl"]')+'.value'),'http://127.0.0.1:11434/v1');
  await wait(q('dialog [data-count]')+'?.textContent==="197"');
  await cdp('Emulation.setDeviceMetricsOverride',{width:800,height:560,deviceScaleFactor:1,mobile:false});
  await evaluate(`{
    const list = ${q('dialog .model-results')};
    list.scrollTop = list.scrollHeight;
  }`);
  assert.equal(await evaluate(q('dialog .model-results')+'.scrollTop>0'),true);
  assert.equal(await evaluate(q('dialog .dialog-head')+'.getBoundingClientRect().top>=0'),true);
  assert.equal(await evaluate(q('dialog .dialog-actions')+'.getBoundingClientRect().bottom<=innerHeight'),true);
  await fill('dialog input[type="search"]','absent');
  assert.match(await evaluate(q('dialog [data-list-status]')+'.textContent'),/没有匹配/);
  await keyPress('Escape',27);
  assert.equal(await evaluate(q('dialog input[type="search"]')+'.value'),'');
  await fill('dialog input[type="search"]','BeTa');
  assert.equal(await evaluate(q('dialog [data-model-list]')+'.children.length'),1);
  await keyPress('Enter',13);
  assert.equal(await evaluate(q('dialog input[name="model"]')+'.value'),'beta');
  await click('dialog [data-discover="test"]');
  await wait(q('dialog [data-discovery-status]')+'?.textContent.includes("18 ms")');
  await fill('dialog input[name="baseUrl"]','http://127.0.0.1/slow');
  assert.equal(await evaluate(q('dialog [data-model-list]')+'.children.length'),0);
  assert.doesNotMatch(await evaluate(q('dialog [data-discovery-status]')+'.textContent'),/连接成功/);
  await click('dialog [data-discover="models"]');
  await fill('dialog input[name="baseUrl"]','http://127.0.0.1/bad');
  await evaluate('window.finishRequest()');
  await click('dialog [data-discover="models"]');
  await wait(q('dialog [data-list-status]')+'?.textContent.includes("列表读取失败")');
  assert.equal(await evaluate(q('dialog [data-model-list]')+'.children.length'),0);
  await fill('dialog input[name="baseUrl"]','https://example.invalid');
  await click('dialog button[type="submit"]');
  assert.match(await evaluate(q('dialog .dialog-feedback')+'.textContent'),/回环地址/);
  await fill('dialog input[name="baseUrl"]','http://127.0.0.1:11434/v1');
  await click('dialog [data-discover="test"]');
  await wait(q('dialog [data-discovery-status]')+'?.textContent.includes("18 ms")');
  await keyPress('s',83,2);
  await wait(q('.model-card-active h4')+'?.textContent === "Ollama"');
  assert.match(await evaluate(q('.model-card [role="status"]')+'.textContent'),/18 ms/);
  await cdp('Emulation.setDeviceMetricsOverride',{width:1366,height:768,deviceScaleFactor:1,mobile:false});
  await evaluate(`{
    const original = window.fetch.bind(window);
    window.fetch = (url, options) => url === '/api/ai/test'
      ? Promise.resolve(Response.json({status:'连接成功', elapsedMs:42}))
      : original(url, options);
  }`);
  await click('.model-card [data-ai^="profile-test:"]');
  await wait(q('.model-card [role="status"]')+'?.textContent.includes("42 ms")');
  await evaluate(`{
    const select = ${q('.model-routing select[name="draft"]')};
    select.selectedIndex = 1;
    select.dispatchEvent(new Event('change', {bubbles:true}));
  }`);
  assert.equal(await evaluate(q('.model-routing button[type="submit"]')+'.disabled'),false);
  await click('[data-reset-routing]');
  assert.equal(await evaluate(q('.model-routing select[name="draft"]')+'.selectedIndex'),0);
  await evaluate(`{
    const select = ${q('.model-routing select[name="draft"]')};
    select.selectedIndex = 1;
    select.dispatchEvent(new Event('change', {bubbles:true}));
  }`);
  await click('.model-routing button[type="submit"]');
  await wait('fetch("/api/ai/settings").then(r=>r.json()).then(s=>s.overrides?.draft === s.default)');
  assert.equal(await evaluate(q('.model-routing select[name="draft"]')+'.selectedIndex'),1);
  await create('交互回归 '+Date.now());
  await evaluate(`{
    const original=window.fetch.bind(window);
    window.fetch=(url,options)=>{
      if(url!=='/api/ai/complete') return original(url,options);
      if (JSON.parse(options.body).stream) {
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"type":"delta","text":"未完的句子"}\\n\\n'));
            options.signal.addEventListener('abort', () => controller.error(new DOMException('Stopped','AbortError')), {once:true});
          }
        }),{headers:{'Content-Type':'text/event-stream'}}));
      }
      return new Promise(resolve=>{window.finishJob=text=>{
        window.finishJob=null;
        resolve(Response.json({text}));
      }});
    };
  }`);
  await click('.nav [data-editor-action=try]');
  await click('.ai-host [data-editor-action=draft]');
  await fill('.editor','雾停的时候，港口只剩一盏灯。林汐起身。');
  await select('.editor',0,14);
  await click('.nav [data-editor-action=organize]');
  assert.match(await evaluate(q('[data-ai=organize-start]')+'.textContent'),/选区/);
  await click('[data-ai=organize-start]');
  await click('dialog [name=stream]');
  await click('dialog [data-ai=send]');
  await wait('!!window.finishJob');
  assert.match(await evaluate(q('[data-progress]')+'.textContent'),/等待完整回复/);
  await click('.nav [data-editor-action=try]');
  await fill('.ai-try-form [name=instruction]','保留原来的节奏');
  await evaluate(`window.finishJob(JSON.stringify({annotations:[
    {type:'情节',text:'谁留下了这盏灯？',quote:'港口只剩一盏灯'},
    {type:'写法',text:'一处光源',quote:'一盏灯'}
  ],cuts:[{title:'远方',quote:'雾停的时候，',reason:'转场'}]}))`);
  await saved();
  assert.equal(await evaluate(q('.ai-try-form [name=instruction]')+'.value'),'保留原来的节奏');
  await click('.nav [data-editor-action=organize]');
  await click('[data-anchor*=" "] .note-anchor');
  const first=await evaluate(q('.note-selected')+'.dataset.note');
  await click('[data-anchor*=" "] .note-anchor');
  assert.notEqual(await evaluate(q('.note-selected')+'.dataset.note'),first);
  await click('.note-selected [data-ai^="note-focus:"]');
  assert.equal(await evaluate(q('mark.ai-flash')+'.textContent'),'一盏灯');
  await click('.note-selected [data-ai^="note-remove:"]');
  await click('dialog [data-ai=cancel]');
  assert.equal(await evaluate('document.querySelectorAll(".ai-note").length'),2);
  await click('[data-cut]');
  await click('[data-ai=cuts-apply]');
  await click('dialog [data-ai=confirm]');
  await wait('!'+q('dialog'));
  await click('.nav [data-editor-action=try]');
  assert.equal(await evaluate(q('.ai-try-form [name=instruction]')+'.value'),'保留原来的节奏');
  await click('.ai-try-form [type=submit]');
  await click('dialog [data-ai=add-service]');
  assert.equal(await evaluate('document.querySelectorAll("dialog[open]").length'),2);
  await keyPress('Escape',27);
  await wait('document.querySelectorAll("dialog[open]").length===1');
  assert.equal(await evaluate(q('dialog [data-text="2"]')+'.value'),'保留原来的节奏');
  await click('dialog [data-toggle="2"]');
  assert.doesNotMatch(await evaluate(q('dialog .ai-payload')+'.textContent'),/保留原来的节奏/);
  await click('dialog [name=stream]');
  await click('dialog [data-ai=send]');
  await wait('!!window.finishJob');
  await fill('.ai-try-form [name=instruction]','第二次要求');
  await evaluate("window.finishJob('一盏灯在雾中摇晃。')");
  await wait('!!'+q('.try-results .ai-output'));
  assert.equal(await evaluate(q('.ai-try-form [name=instruction]')+'.value'),'第二次要求');
  assert.equal(await evaluate('document.activeElement === '+q('.ai-try-form [name=instruction]')),true);
  await click('.ai-try-form [type=submit]');
  await click('dialog [data-ai=send]');
  await wait(q('[data-job]')+'?.textContent === "未完的句子"');
  assert.match(await evaluate(q('[data-progress]')+'.textContent'),/已收到 5 字符/);
  await click('[data-ai^="stop:"]');
  await wait(q('.try-results .ai-warning')+'?.textContent.includes("已停止")');
  assert.equal(await evaluate(q('.try-results .ai-output')+'.textContent'),'未完的句子');
  assert.match(await evaluate(q('.try-results small')+'.textContent'),/首段 .*用时/);
  await click('[data-ai^="draft-retry:"]');
  await wait('!!'+q('dialog'));
  assert.match(await evaluate(q('dialog .ai-payload')+'.textContent'),/第二次要求/);
  await click('dialog [name=stream]');
  await click('dialog [data-ai=send]');
  await wait('!!window.finishJob');
  await evaluate("window.finishJob('重试后的完整句子。')");
  await wait('document.querySelectorAll(".try-results .ai-output").length===3');
  assert.equal(await evaluate(q('.try-results .ai-output')+'.textContent'),'重试后的完整句子。');
  console.log('通过：中止流式输出、保留部分文字、重新核对后独立重试。');
  await click('.nav [data-editor-action=experience]');
  await click('[data-ai=experience-new]');
  await click('dialog [type=submit]');
  await fill('dialog textarea[name=text]','练习以物写人');
  await click('dialog [type=submit]');
  assert.match(await evaluate(q('dialog .dialog-feedback')+'.textContent'),/勾选/);
  assert.equal(await evaluate(q('dialog textarea[name=text]')+'.value'),'练习以物写人');
  await click('dialog [name=selected]');
  await click('dialog [type=submit]');
  await wait('!!'+q('.ai-experience-text'));
  await saved();
  await click('.nav [data-editor-action=chapters]');
  await click('[data-editor-action=editChapter]');
  await fill('.editor','雾散了，远处的汽笛也停了。');
  await click('[data-editor-action=compare]');
  await click('dialog [data-change]');
  await fill('.ai-talk-form [name=author]','为什么这一版显得安静？');
  await click('[data-ai=discussion-list]');
  await click('[data-ai^="discussion-open:"]');
  assert.equal(await evaluate(q('.ai-talk-form [name=author]')+'.value'),'为什么这一版显得安静？');
  await click('.ai-talk-form [type=submit]');
  await click('dialog [name=stream]');
  await click('dialog [data-ai=send]');
  await wait('!!window.finishJob');
  assert.equal(await evaluate(q('.ai-talk-form')+'.hidden'),true);
  await evaluate(`window.finishJob(JSON.stringify({change:'加了声音的变化。'}))`);
  await wait('!!'+q('.ai-message dd'));
  assert.equal(await evaluate(q('.ai-talk-form [name=author]')+'.value'),'');
  await saved();
  console.log('通过：嵌套配置弹窗、发送排除、对稿草稿保留与防重复发送。');
  console.log('通过：选区整理、重叠边注、采用切点、后台任务保留输入、试写与离线手记。');
  await click('[data-editor-action=models]');
  await wait('!!'+q('.model-card'));
  await click('.model-card [data-ai^="profile-delete:"]');
  await click('dialog [data-ai="confirm"]');
  await wait('!'+q('.model-card'));
  assert.match(await evaluate(q('.model-routing select[name="draft"]')+'.selectedOptions[0].textContent'),/已移除/);
  console.log('通过：模型预设、默认服务、卡片测试状态、用途分配和删除后的失效提示。');
  await click('.nav [data-editor-action="draft"]');
  const stamp=Date.now();await create('编辑器测试甲 '+stamp);
  await evaluate(q('.book-switch')+'.focus()');
  await click('.book-switch');
  assert.equal(await evaluate('document.querySelector("dialog:modal")?.getAttribute("aria-labelledby") === document.querySelector("dialog:modal h2")?.id'),true);
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await wait('!'+q('dialog'));
  assert.equal(await evaluate('document.activeElement === '+q('.book-switch')),true);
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
  assert.equal(await evaluate('document.querySelector("dialog:modal select")?.options.length'),2);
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
  await evaluate('window.beforeTestReload = true');
  await cdp('Page.reload');
  await wait('!window.beforeTestReload && document.readyState==="complete" && '+q('.editor')+'?.value === "失败时保留的最后一句。"');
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
