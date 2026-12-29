import {aiState,uid,sourceRange,checkRange,resolveProfile,blocksToMessages,visibleText,parseOrganization,mergeAnnotations,selectExperiences,experienceText,saveExperiences,TASKS,TYPES,uniqueOffset} from './ai-core.mjs';
import {ensureChapters} from './model.js';

const esc = v => String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stamp = () => new Date().toISOString();
const date = v => v ? new Date(v).toLocaleString('zh-CN',{hour12:false}) : '';
const block = (label,text,optional=false) => ({label,text:text??'',enabled:true,optional});
const btn = (action,label,cls='') => `<button type="button" data-ai="${action}" class="ai-btn ${cls}">${label}</button>`;
const field = (label,name,value='',type='text',extra='') => `<label class="ai-field"><span>${label}</span><input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const area = (label,name,value='',rows=3) => `<label class="ai-field"><span>${label}</span><textarea name="${name}" rows="${rows}">${esc(value)}</textarea></label>`;
const heading = (title,sub='') => `<header class="ai-heading"><h2>${title}</h2><p>${sub}</p></header>`;
const empty = text => `<div class="ai-empty">${text}</div>`;
async function api(path,method='GET',body,signal) {
  const res=await fetch('/api/ai/'+path,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,signal});
  if(!res.ok){let msg='操作失败，请重试';try{msg=(await res.json()).error||msg}catch{}throw Error(msg)}
  return res;
}
async function json(path,method,body){return (await api(path,method,body)).json()}
async function streamRequest(profile,messages,signal,onDelta,stream=true) {
  const res=await api('complete','POST',{profileId:profile.id,target:{baseUrl:profile.baseUrl,model:profile.model,kind:profile.kind},messages,stream},signal);
  if(!stream){const result=await res.json();onDelta(result.text);return}
  const reader=res.body.getReader(), decoder=new TextDecoder();let buffer='',done=false;
  try {
    while(true){
      const part=await reader.read();buffer+=decoder.decode(part.value??new Uint8Array(),{stream:!part.done});
      let i;while((i=buffer.indexOf('\n\n'))>=0){
        const line=buffer.slice(0,i);buffer=buffer.slice(i+2);
        if(!line.startsWith('data:'))continue;
        const e=JSON.parse(line.slice(5).trim());
        if(e.type==='delta')onDelta(e.text);
        if(e.type==='error')throw Error(e.text);
        if(e.type==='done')done=true;
      }
      if(part.done)break;
    }
    if(!done)throw Error('连接中断，已保留部分输出');
  } finally {reader.releaseLock()}
}
function dialog(html) {
  const overlay=document.createElement('div');overlay.className='ai-overlay';
  overlay.innerHTML=`<section class="ai-modal" role="dialog" aria-modal="true">${html}</section>`;
  document.body.append(overlay);
  const previous=document.activeElement;
  const close=()=>{overlay.remove();previous?.focus?.()};
  overlay.addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();close()}});
  overlay.querySelector('input,textarea,button')?.focus();
  return {el:overlay,close};
}
const modalHead = title => `<div class="ai-modal-head"><h2>${title}</h2>${btn('close','×','ai-quiet')}</div>`;
function modalClose(d){d.el.querySelector('[data-ai="close"]')?.addEventListener('click',d.close)}
function formData(el){return Object.fromEntries(new FormData(el.querySelector('form')).entries())}
const ORG_PROMPT = '整理以下原文。只输出 JSON 对象 {"annotations":[{"type":"情节|设定候选|写法|读者感受|暂不揭晓","quote":"逐字引用原文中唯一的一段","text":"建议或解释"}],"cuts":[{"quote":"切点之前的唯一原句","title":"下一章标题","reason":"分章理由"}]}。同一原句可有多个不同类型的边注。推测标为候选，不改原文。不要在末尾设切点。没有建议时返回空数组。';
const DRAFT_PROMPT = '根据提供的范围试写小说正文，遵守本次要求和已选上下文。只输出样稿正文，保留作者未要求揭晓的内容。';
const TALK_PROMPT = '围绕两版的实际差异讨论。区分文字变化、可能得失和动机推测，作者纠正时认真核对原句。只输出 JSON {"change":"文字变化","tradeoff":"可能得失","hypothesis":"动机推测，标明不确定","question":"向作者提出的问题","suggestions":[{"text":"可供作者挑选的经验"}]}。不要将推测当作作者结论。';

export function mountAI(container,{getBook,updateBook,getSelection,save=async()=>true,notify=()=>{},openPanel=()=>{},applyCuts=()=>{}}) {
  container.classList.add('ai-workspace');
  let page='', options={}, settings={profiles:[],default:'',overrides:{}}, activeDiscussion='', jobs=new Map(), lastRaw='';
  const book=()=>getBook();
  const state=()=>aiState(book());
  const change=(fn,id=book().id)=>updateBook(b=>fn(aiState(b),b),id);
 const tell=e=>notify(e?.message??String(e));
  async function loadSettings(){settings=await json('settings');return settings}
  function render(){
    if(!book())return;
    container.dataset.page=page;
    if(page==='models')renderModels();
    if(page==='organize')renderOrganize();
    if(page==='try')renderTry();
    if(page==='dialogue')renderDialogue();
    if(page==='experience')renderExperiences();
  }
  function navigate(name,opts={}){page=name;options=opts;lastRaw='';if(name==='dialogue'&&opts.before!==undefined)createDiscussion(opts);else if(name==='dialogue')activeDiscussion=opts.id??'';render();if(name==='models')loadSettings().then(render).catch(tell)}
  function createDiscussion(o){
    const before=String(o.before??''),after=String(o.after??'');
    if(before===after){activeDiscussion='';return}
    const d={id:uid(),before,after,beforeName:o.beforeName??'改前',afterName:o.afterName??'改后',beforeId:o.beforeId??'',afterId:o.afterId??'',chapterId:o.chapterId??'',intent:o.intent??'',messages:[],createdAt:stamp(),closed:false};
    change(s=>s.discussions.unshift(d));activeDiscussion=d.id;
  }
  const currentDiscussion=()=>state().discussions.find(d=>d.id===activeDiscussion);
  const findSource=()=>checkRange(sourceRange(book().draft,getSelection?.()));
  function isCurrentSource(src){return src.documentId==='draft'&&book().draft?.revision===src.revision&&book().draft?.text?.slice(src.start,src.end)===src.text}
  function location(n){
    const text=book().draft?.text??'';
    const a=n.anchor;
    return a?.status==='located'&&text.slice(a.start,a.end)===n.quote?a.start:-1;
  }
  async function preview(task,blocks,onConfirm,{source=null,bookId=book().id,preferred=''}={}){
    await loadSettings();
    let temp=preferred, chosen=resolveProfile(settings,task,temp), snapshot=null;
    const d=dialog(modalHead('核对发送内容')+`<p class="ai-lead">只有确认后才会向所选服务发送以下文字。可逐项删改。</p>
      <label class="ai-field"><span>本次服务</span><select name="profile"><option value="">按用途设置</option>${settings.profiles.map(p=>`<option value="${esc(p.id)}">${esc(p.name)} · ${esc(p.model)}</option>`).join('')}</select></label>
      <div class="ai-target"></div><label class="ai-check"><input type="checkbox" name="stream" checked> 分段显示输出</label><div class="ai-blocks"></div>
      <details><summary>查看完整发送文本</summary><pre class="ai-payload"></pre></details>
      <p class="ai-warning ai-preview-warning"></p><footer class="ai-actions">${btn('cancel','取消','ai-quiet')}${btn('send','确认并发送','ai-primary')}</footer>`);
    modalClose(d);d.el.querySelector('[data-ai="cancel"]').onclick=d.close;
    const target=d.el.querySelector('.ai-target'), list=d.el.querySelector('.ai-blocks'), payload=d.el.querySelector('.ai-payload'), warning=d.el.querySelector('.ai-preview-warning'), send=d.el.querySelector('[data-ai="send"]');
    const draw=()=>{list.innerHTML=blocks.map((b,i)=>`<div class="ai-block"><label><input type="checkbox" data-toggle="${i}" ${b.enabled?'checked':''} ${b.optional?'':'disabled'}> ${esc(b.label)}${b.optional?' · 可移除':''}</label><textarea data-text="${i}" rows="${Math.min(8,Math.max(2,Math.ceil(b.text.length/65)))}">${esc(b.text)}</textarea></div>`).join('')};
    const refresh=()=>{
      chosen=resolveProfile(settings,task,temp);
      target.className='ai-target '+(chosen?.kind==='remote'?'ai-remote':'');
      target.textContent=chosen?`${chosen.kind==='remote'?'将离开本机':'本机服务'} · ${chosen.name} / ${chosen.model} · ${chosen.baseUrl}`:'未选择可用服务。请先在模型设置中配置或重新选择。';
      payload.textContent=blocksToMessages(blocks).map(m=>m.content).join('\n\n');
      const stale=source&&book().id===bookId&&!isCurrentSource(source);
      warning.textContent=stale?'原稿已变化。此预览仍使用打开时的快照，建议取消后重新核对。':'未标记的秘密无法自动识别，请检查全部文字。';
      send.disabled=!chosen||!blocksToMessages(blocks).length;
    };
    draw();refresh();
    const picker=d.el.querySelector('[name="profile"]');if(preferred&&settings.profiles.some(p=>p.id===preferred))picker.value=preferred;
    picker.onchange=e=>{temp=e.target.value;refresh()};
    list.oninput=e=>{const el=e.target;if(el.dataset.text!==undefined)blocks[+el.dataset.text].text=el.value;if(el.dataset.toggle!==undefined){blocks[+el.dataset.toggle].enabled=el.checked;el.closest('.ai-block').querySelector('textarea').disabled=!el.checked}refresh()};
    send.onclick=()=>{if(!chosen||!send.isConnected)return; snapshot={profile:{...chosen},messages:blocksToMessages(blocks),blocks:structuredClone(blocks),stream:d.el.querySelector('[name="stream"]').checked};send.disabled=true;d.close();onConfirm(snapshot)};
  }
  async function run(task,blocks,meta,done){
    try{await preview(task,blocks,snap=>{
      const id=uid(),controller=new AbortController(), job={id,bookId:meta.bookId,controller,text:'',task};jobs.set(id,job);
      if(page&&book().id===meta.bookId)render();
      (async()=>{
        let error='';
        try{await streamRequest(snap.profile,snap.messages,controller.signal,t=>{job.text+=t;const live=container.querySelector('[data-job="'+id+'"]');if(live)live.textContent=job.text},snap.stream)}
        catch(e){error=controller.signal.aborted?'已停止，保留未完成内容':e.message}
        finally{jobs.delete(id);await done({text:job.text,error,snapshot:snap,id});if(book().id===meta.bookId)render()}
      })().catch(tell);
    },{source:meta.source,bookId:meta.bookId,preferred:meta.preferred})}catch(e){tell(e)}
  }
  function jobHTML(task){return [...jobs.values()].filter(j=>j.bookId===book().id&&j.task===task).map(j=>`<section class="ai-card"><div class="ai-row"><strong>正在生成</strong>${btn('stop:'+j.id,'停止','ai-quiet')}</div><pre data-job="${j.id}">${esc(j.text)}</pre></section>`).join('')}
  function renderModels(){
    const choice=(id)=>`<option value="">按默认服务</option>${id&&!settings.profiles.some(p=>p.id===id)?`<option value="${esc(id)}" selected>服务已移除，请重选</option>`:''}${settings.profiles.map(p=>`<option value="${esc(p.id)}" ${p.id===id?'selected':''}>${esc(p.name)} · ${esc(p.model)}</option>`).join('')}`;
    container.innerHTML=heading('模型设置','配置本机或远程文本服务。密钥由 Windows 凭据管理器保管。')+
      `<div class="ai-row"><h3>服务连接</h3>${btn('profile-new','＋ 添加服务','ai-primary')}</div>
      ${settings.profiles.length?settings.profiles.map(p=>`<section class="ai-card"><div class="ai-row"><strong>${esc(p.name)}</strong><span class="ai-tag">${p.kind==='remote'?'远程':'本机'}</span></div><p>${esc(p.model)} · ${esc(p.baseUrl)}</p><small>${p.hasKey?'已保存凭据':'无密钥'}</small><div class="ai-actions">${btn('profile-test:'+p.id,'测试连接')}${btn('profile-edit:'+p.id,'编辑')}${btn('profile-delete:'+p.id,'删除','ai-quiet')}</div></section>`).join(''):empty('还没有服务连接。写作、手改、比较与离线手记均可继续使用。')}
      <h3>用途选择</h3><form class="ai-settings-form"><label class="ai-field"><span>默认服务</span><select name="default"><option value="">未设置</option>${settings.profiles.map(p=>`<option value="${esc(p.id)}" ${settings.default===p.id?'selected':''}>${esc(p.name)} · ${esc(p.model)}</option>`).join('')}${settings.default&&!settings.profiles.some(p=>p.id===settings.default)?'<option selected value="">原默认服务已移除</option>':''}</select></label>
      ${Object.entries(TASKS).map(([key,label])=>`<label class="ai-field"><span>${label}</span><select name="${key}">${choice(settings.overrides?.[key])}</select></label>`).join('')}
      <div class="ai-actions"><button type="submit" class="ai-btn ai-primary">保存用途设置</button></div></form>`;
    container.querySelector('.ai-settings-form').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{settings=await json('settings','PUT',{default:f.get('default'),overrides:Object.fromEntries(Object.keys(TASKS).map(k=>[k,f.get(k)]))});render();notify('用途设置已保存')}catch(err){tell(err)}};
  }
  function profileForm(id){
    const p=settings.profiles.find(x=>x.id===id)??{name:'',baseUrl:'',model:'',kind:'local'};
    const d=dialog(modalHead(id?'编辑服务':'添加文本服务')+`<form>
      ${field('显示名称','name',p.name,'text','required maxlength="128"')}
      <label class="ai-field"><span>服务类型</span><select name="kind"><option value="local" ${p.kind==='local'?'selected':''}>本机服务</option><option value="remote" ${p.kind==='remote'?'selected':''}>远程服务</option></select></label>
      ${field('基础地址','baseUrl',p.baseUrl,'url','required placeholder="http://127.0.0.1:8080/v1"')}
      ${field('模型名','model',p.model,'text','required placeholder="手动填写服务提供的模型名"')}
      ${field(p.hasKey?'新密钥（留空保留）':'密钥（按需填写）','key','','password','autocomplete="new-password"')}
      ${p.hasKey?'<label class="ai-check"><input type="checkbox" name="clearKey"> 清除已保存密钥</label>':''}
      <p class="ai-muted">保存配置不会发送稿件。远程地址须使用 HTTPS，本机地址须为回环地址。</p>
      <div class="ai-actions"><button type="submit" class="ai-btn ai-primary">保存连接</button></div></form>`);
    modalClose(d);d.el.querySelector('form').onsubmit=async e=>{e.preventDefault();const f=formData(d.el);f.clearKey=!!f.clearKey;try{settings=await json(id?'profiles/'+id:'profiles',id?'PUT':'POST',f);d.close();render();notify('服务配置已保存')}catch(err){tell(err)}};
  }
  async function profileTest(id){
    notify('正在发送固定连接测试文字');
    try{const r=await json('test','POST',{profileId:id});notify(r.status+' · '+r.model)}catch(e){tell(e)}
  }
  function confirmAction(title,text,action){
    const d=dialog(modalHead(title)+`<p>${esc(text)}</p><div class="ai-actions">${btn('cancel','取消','ai-quiet')}${btn('confirm','确认','ai-primary')}</div>`);
    modalClose(d);d.el.querySelector('[data-ai="cancel"]').onclick=d.close;
    d.el.querySelector('[data-ai="confirm"]').onclick=async()=>{try{await action();d.close()}catch(e){tell(e)}};
  }
  async function startOrganize(){
    try{
      const source=findSource();if(!await save())throw Error('请先保存当前作品');const bookId=book().id;
      await run('organize',[block('整理要求',ORG_PROMPT),block('原文',source.text)],{bookId,source},result=>{
        const parsed=parseOrganization(result.text,source);
        change((s,b)=>{
          s.runs??=[];s.runs.unshift({id:result.id,kind:'organize',source,raw:result.text,error:result.error||parsed.error||'',createdAt:stamp(),model:result.snapshot.profile.name});
          if(result.error||parsed.error)return;
          for(const n of parsed.annotations)if(n.anchor&&b.draft.revision!==source.revision){n.anchor.status='unlocated';n.start=null;n.end=null;n.status='旧稿待定位'}
          s.annotations=mergeAnnotations(s.annotations,parsed.annotations);
          s.cutSuggestions={source,cuts:parsed.cuts};
        },bookId);
        if(result.error)notify(result.error);
      });
    }catch(e){tell(e)}
  }
  function markedDraft(){
    const text=book().draft?.text??'',ranges=[];
    for(const n of state().annotations){const at=location(n);if(!n.dismissed&&at>=0)ranges.push({start:at,end:at+n.quote.length,id:n.id})}
    ranges.sort((a,b)=>a.start-b.start||b.end-a.end);
    let pos=0,out='';
    for(const r of ranges){if(r.start<pos)continue;out+=esc(text.slice(pos,r.start))+`<mark data-anchor="${r.id}">${esc(text.slice(r.start,r.end))}</mark>`;pos=r.end}
    return out+esc(text.slice(pos));
  }
  function renderOrganize(){
    const s=state(),draft=book().draft?.text??'',notes=s.annotations.filter(n=>!n.dismissed),cs=s.cutSuggestions;
    container.innerHTML=heading('整理建议','原稿保持连续。核对每条边注的依据，按需修正或采用切点。')+
      `<div class="ai-actions">${btn('organize-start','整理选区或整稿','ai-primary')}${btn('try-open','试写','ai-quiet')}</div>
      ${jobHTML('organize')}
      <div class="ai-organize"><section class="ai-manuscript"><div class="ai-eyebrow">原稿</div><div class="ai-prose">${draft?markedDraft():'<span class="ai-muted">先在草稿页写下文字。</span>'}</div></section>
      <aside class="ai-notes"><div class="ai-eyebrow">边注 · ${notes.length}</div>
      ${notes.length?notes.map(n=>`<article class="ai-note ${n.type==='暂不揭晓'?'ai-red':''}" data-note="${n.id}">
        <div class="ai-row"><strong>${esc(n.type)}</strong><span class="ai-tag">${location(n)<0?'待定位':esc(n.status)}</span></div>
        <p>${esc(n.text)}</p><blockquote>${esc(n.quote)}</blockquote>
        <div class="ai-actions">${btn('note-focus:'+n.id,'定位')}${btn('note-edit:'+n.id,'修改')}${btn('note-link:'+n.id,'重连')}${btn('note-remove:'+n.id,'移除','ai-quiet')}</div>
        ${n.type==='暂不揭晓'?`<label class="ai-check"><input type="checkbox" data-hidden="${n.id}" ${n.hidden?'checked':''}> 试写时隐藏这段原句</label>`:''}
      </article>`).join(''):empty('整理后，带原句依据的建议会出现在这里。')}</aside></div>
      ${cs?`<section class="ai-card"><div class="ai-row"><h3>建议切点</h3>${btn('cuts-apply','采用选中的切点','ai-primary')}</div>
      ${!isCurrentSource(cs.source)?'<p class="ai-warning">原稿已变化，请重新整理后采用。</p>':''}
      ${cs.cuts.map(c=>`<label class="ai-cut"><input type="checkbox" data-cut="${c.id}" ${c.valid?'checked':'disabled'}><span><strong>${esc(c.title||'下一章')}</strong> · ${esc(c.reason)}<small>在「${esc(c.quote)}」之后 ${c.valid?'':' · 无法定位'}</small></span></label>`).join('')||empty('没有建议切点。')}</section>`:''}
      ${(s.runs??[]).length?`<details class="ai-history"><summary>整理记录</summary>${s.runs.map(r=>`<details><summary>${esc(date(r.createdAt))} · ${esc(r.model)} ${r.error?'· 未应用':''}</summary><p>${esc(r.error)}</p><pre>${esc(r.raw)}</pre></details>`).join('')}</details>`:''}`;
  }
  function noteEdit(id,link=false){
    const n=state().annotations.find(x=>x.id===id);if(!n)return;
    const draft=book().draft?.text??'';
    const d=dialog(modalHead(link?'重新定位原句':'修改边注')+`<form>
      ${link?`<p class="ai-muted">从原稿中选择唯一的原句，或在下方粘贴原句。</p><textarea class="ai-link-source" readonly rows="7">${esc(draft)}</textarea>${btn('use-selection','使用选中文字')}${area('新的原句','quote',n.quote) }`:
      `<label class="ai-field"><span>类型</span><select name="type">${TYPES.map(t=>`<option ${t===n.type?'selected':''}>${t}</option>`).join('')}</select></label>${area('作者修订','text',n.text)}`}
      <div class="ai-actions"><button type="submit" class="ai-btn ai-primary">保存修改</button></div></form>`);
    modalClose(d);
    let selectedRange=null;
    if(link)d.el.querySelector('[data-ai="use-selection"]').onclick=()=>{const t=d.el.querySelector('.ai-link-source');selectedRange={start:t.selectionStart,end:t.selectionEnd};d.el.querySelector('[name="quote"]').value=t.value.slice(t.selectionStart,t.selectionEnd)};
    d.el.querySelector('form').onsubmit=e=>{e.preventDefault();const f=formData(d.el);
      if(link){const explicit=selectedRange&&draft.slice(selectedRange.start,selectedRange.end)===f.quote&&f.quote;const at=explicit?selectedRange.start:uniqueOffset(draft,f.quote);if(at<0){notify('原句不存在或有多处，请从原稿明确选择');return}const revision=book().draft.revision;change(s=>{const x=s.annotations.find(a=>a.id===id);const end=at+f.quote.length;Object.assign(x,{quote:f.quote,start:at,end,revision,valid:true,status:'作者定位',anchor:{start:at,end,revision,quote:f.quote,before:draft.slice(Math.max(0,at-24),at),after:draft.slice(end,end+24),status:'located'}})})}
      else{if(!f.text.trim())return;change(s=>{const x=s.annotations.find(a=>a.id===id);Object.assign(x,{type:f.type,text:f.text,status:'作者修订'})})}
      d.close();render();
    };
  }
  function applySuggestions(){
    const cs=state().cutSuggestions;if(!cs)return;
    if(!isCurrentSource(cs.source)){notify('原稿已变化，请重新整理');return}
    const ids=[...container.querySelectorAll('[data-cut]:checked')].map(e=>e.dataset.cut);
    const cuts=cs.cuts.filter(c=>c.valid&&ids.includes(c.id)).map(c=>({offset:c.offset,title:c.title||'新章'}));
    if(!cuts.length){notify('请先选中有效切点');return}
    confirmAction('采用建议切点',`将在当前范围内采用 ${cuts.length} 个切点。已有正文的归属需要在章节页确认。`,async()=>{
      const applied=await applyCuts(cuts,{start:cs.source.start,end:cs.source.end,revision:cs.source.revision});
      if(applied===false)return;
      change(s=>{s.cutSuggestions=null});render();notify('切点已提交，详情请在章节页核对');
    });
  }
  function availableSources(){
    const b=book(), list=[],sel=getSelection?.();
    let doc=sel?.documentId==='draft'?b.draft:null,chapterId='';
    if(!doc&&sel){for(const c of b.chapters??[]){const v=c.working?.id===sel.documentId?c.working:c.versions?.find(v=>v.id===sel.documentId);if(v){doc=v;chapterId=c.id;break}}}
    if(doc&&sel.end>sel.start&&doc.text.slice(sel.start,sel.end)===sel.text)list.push({key:'selection',label:'当前选区',text:sel.text,start:sel.start,end:sel.end,revision:b.draft.revision,documentId:sel.documentId,chapterId});
    for(const c of b.chapters??[])if(c.source)list.push({key:'chapter:'+c.id,label:'原稿章节 · '+c.title,text:c.source,start:c.start,end:c.end,revision:b.draft.revision,documentId:'draft',chapterId:c.id});
    if(b.draft?.text)list.push({key:'draft',label:'整篇原稿',text:b.draft.text,start:0,end:b.draft.text.length,revision:b.draft.revision,documentId:'draft',chapterId:''});
    return list;
  }
  function renderTry(){
    const sources=availableSources(),exps=selectExperiences(state().experiences);
    container.innerHTML=heading('选段试写','每次试写保留独立样稿与发送记录。可以直接从选段开始，无需先分章。')+
      `<form class="ai-try-form">
      <label class="ai-field"><span>试写起点</span><select name="source">${sources.map(s=>`<option value="${esc(s.key)}">${esc(s.label)} · ${s.text.length} 字符</option>`).join('')}</select></label>
      <div class="ai-source-preview"></div>
      ${area('本次写作要求','instruction','','3')}
      <label class="ai-field"><span>观察角度</span><select name="perspective"><option>读者</option><option>角色</option><option>作者</option></select></label>
      ${area('选用前文或设定','context','','3')}${area('写作意图','intent','','2')}
      <fieldset><legend>本书已启用的经验</legend>${exps.length?exps.map(e=>`<label class="ai-cut"><input type="checkbox" name="experience" value="${e.id}" checked><span>${esc(e.text)}<small>因已在本书启用而列入，可临时跳过。</small></span></label>`).join(''):'<p class="ai-muted">暂无启用的经验。</p>'}</fieldset>
      <div class="ai-actions"><button type="submit" class="ai-btn ai-primary" ${sources.length?'':'disabled'}>核对试写内容</button></div></form>
      ${jobHTML('draft')}<h3>样稿记录</h3>
      ${state().drafts.length?state().drafts.map(d=>`<article class="ai-card"><div class="ai-row"><strong>${esc(d.name)}</strong><span class="ai-tag">${d.error?'未完成':'已生成'}</span></div>
      <small>${esc(date(d.createdAt))} · ${esc(d.profile.name)} / ${esc(d.profile.model)}</small>
      ${d.error?`<p class="ai-warning">${esc(d.error)}</p>`:''}<pre class="ai-output">${esc(d.text||'没有收到文字')}</pre>
      <div class="ai-actions">${btn('draft-copy:'+d.id,'选段转为手改')}${btn('draft-retry:'+d.id,'重新试写')}${btn('draft-record:'+d.id,'来源与发送记录','ai-quiet')}</div></article>`).join(''):empty('生成的样稿会在这里并列保存。')}`;
    const form=container.querySelector('form'),select=form.elements.source,show=()=>{const s=sources.find(x=>x.key===select.value);container.querySelector('.ai-source-preview').innerHTML=s?`<details><summary>查看起点原文 · ${s.text.length} 字符</summary><pre>${esc(s.text)}</pre></details>`:''};
    select.onchange=show;show();
    form.onsubmit=async e=>{e.preventDefault();const f=new FormData(form),s=sources.find(x=>x.key===f.get('source'));if(!s)return;
      try{
        checkRange(s);if(!await save())throw Error('请先保存当前作品');const bookId=book().id;
        const perspective=f.get('perspective'),notes=state().annotations;
        const visible=t=>visibleText(t,notes,perspective);
        const blocks=[block('试写要求',DRAFT_PROMPT),block('起点',visible(s.text)),block('本次指令',visible(f.get('instruction')||''),true),block('观察角度',perspective,true),block('前文与设定',visible(f.get('context')||''),true),block('写作意图',visible(f.get('intent')||''),true)];
        for(const id of f.getAll('experience')){const x=exps.find(v=>v.id===id);if(x)blocks.push(block('本书经验',visible(experienceText(x)),true))}
        await runDraft(blocks,{bookId,source:s});
      }catch(err){tell(err)}
    };
  }
  async function runDraft(blocks,meta){
    await run('draft',blocks,meta,async result=>{
      const record={id:result.id,name:'试写 '+date(stamp()),text:result.text,error:result.error,source:meta.source,profile:result.snapshot.profile,blocks:result.snapshot.blocks,messages:result.snapshot.messages,createdAt:stamp()};
      await change((s,b)=>{
        s.drafts.unshift(record);
        const c=b.chapters?.find(c=>c.id===meta.source.chapterId);
        if(c&&record.text)c.versions.push({id:record.id,name:record.name,text:record.text,kind:'ai',createdAt:record.createdAt,aiSource:{draftId:record.id,partial:!!record.error}});
      },meta.bookId);
      if(result.error)notify(result.error);
    });
  }
  function recordView(record){
    const d=dialog(modalHead('来源与发送记录')+`<p class="ai-muted">${esc(record.profile.name)} · ${esc(record.profile.model)} · ${esc(date(record.createdAt))}</p>
      <h3>来源快照</h3><pre>${esc(record.source.text)}</pre><h3>实际发送文字</h3><pre>${esc(record.messages.map(x=>x.content).join('\n\n'))}</pre>`);modalClose(d);
  }
  function copyDraft(id){
    const record=state().drafts.find(d=>d.id===id);if(!record?.text)return;
    const chapters=book().chapters??[];
    if(!chapters.length&&!book().draft?.text){notify('请先在草稿页建立章节。');return}
    const d=dialog(modalHead('选段转为手改')+`<form><p class="ai-muted">选择下方文字的一部分，或使用整段。已有手改会先留存为快照。</p>
      <textarea class="ai-copy-source" readonly rows="8">${esc(record.text)}</textarea>
      <label class="ai-field"><span>目标章节</span><select name="chapter">${chapters.length?chapters.map(c=>`<option value="${c.id}">${esc(c.title)}</option>`).join(''):'<option value="">建立第 1 章</option>'}</select></label>
      <label class="ai-field"><span>写入方式</span><select name="mode"><option value="replace">以所选文字另起手改</option><option value="append">追加到当前手改</option></select></label>
      <div class="ai-actions"><button class="ai-btn ai-primary" type="submit">保存手改</button></div></form>`);
    modalClose(d);d.el.querySelector('form').onsubmit=async e=>{e.preventDefault();const t=d.el.querySelector('.ai-copy-source'),text=t.value.slice(t.selectionStart,t.selectionEnd)||t.value,f=formData(d.el);
      await change((s,b)=>{ensureChapters(b);const c=f.chapter?b.chapters.find(x=>x.id===f.chapter):b.chapters[0];if(!c)return;
        if(!c.versions.some(v=>v.id===record.id))c.versions.push({id:record.id,name:record.name,text:record.text,kind:'ai',createdAt:record.createdAt,aiSource:{draftId:record.id,partial:!!record.error}});
        if(c.working?.text&&!c.versions.some(v=>v.text===c.working.text))c.versions.push({id:uid(),name:'复制前的手改',text:c.working.text,kind:'manual',createdAt:stamp()});
        const prior=f.mode==='append'?(c.working?.text??c.source??''):'';
        c.working={id:uid(),text:prior?prior+'\n\n'+text:text};
      });d.close();notify('已保存到目标章节的手改稿');
    };
  }
  function dialogueBlocks(d,author=''){
    const history=d.messages.map(m=>(m.role==='user'?'作者':'AI')+'：'+m.text).join('\n\n');
    return [block('对稿要求',TALK_PROMPT),block('改前 · '+d.beforeName,d.before||'〔空，无对应文字〕'),block('改后 · '+d.afterName,d.after||'〔空，无对应文字〕'),block('作者意图',d.intent,true),block('此前讨论',history,true),block('作者本轮说明',author,true)];
  }
  function talkResult(raw){
    try{const v=JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
      if(v&&typeof v.change==='string')return v;
    }catch{}
    return null;
  }
  async function sendDialogue(author='',intent=''){
    const d=currentDiscussion();if(!d||d.before===d.after){notify('两版相同，无需对稿');return}
    const bookId=book().id,discussionId=d.id;
    await run('dialogue',dialogueBlocks({...d,intent},author),{bookId},async result=>{
      const parsed=talkResult(result.text);
      await change(s=>{const x=s.discussions.find(v=>v.id===discussionId);if(!x)return;
        x.intent=intent;
        if(author.trim())x.messages.push({role:'user',text:author,createdAt:stamp()});
        x.messages.push({role:'assistant',text:result.text,structured:parsed,error:result.error,profile:result.snapshot.profile,messages:result.snapshot.messages,createdAt:stamp()});
      },bookId);
      if(result.error)notify(result.error);
    });
  }
  function renderDialogue(){
    const s=state(),d=currentDiscussion();
    if(!d){
      container.innerHTML=heading('对稿','在章节页比较两版，选择具体差异后进入对稿。')+
        (s.discussions.length?s.discussions.map(x=>`<section class="ai-card"><strong>${esc(x.beforeName)} → ${esc(x.afterName)}</strong><p>${esc(date(x.createdAt))}</p><div class="ai-actions">${btn('discussion-open:'+x.id,'回看')}${btn('discussion-delete:'+x.id,'删除','ai-quiet')}</div></section>`).join(''):empty('还没有对稿记录。可以在章节页选择两版并重新配对。'))+
        `<div class="ai-actions">${btn('experience-open','写离线手记')}</div>`;
      return;
    }
    container.innerHTML=heading('聊聊这处改动','两份原句已固定。讨论和作者的最终经验分别保存。')+
      `<div class="ai-pair"><section><div class="ai-eyebrow">${esc(d.beforeName)}</div><pre>${esc(d.before||'〔空，无对应文字〕')}</pre></section><section><div class="ai-eyebrow">${esc(d.afterName)}</div><pre>${esc(d.after||'〔空，无对应文字〕')}</pre></section></div>
      <details class="ai-intent"><summary>作者意图${d.intent?' · 已填写':''}</summary>${area('本次写作意图','intent',d.intent,2)}</details>
      <h3>讨论</h3>${d.messages.map(m=>`<article class="ai-message"><div class="ai-eyebrow">${m.role==='user'?'作者原话':'AI · 建议与推测'}</div>
      ${m.structured?`<dl>${[['change','文字变化'],['tradeoff','可能得失'],['hypothesis','动机推测'],['question','待讨论']].filter(([k])=>m.structured[k]).map(([k,label])=>`<dt>${label}</dt><dd>${esc(m.structured[k])}</dd>`).join('')}</dl>`:`<pre>${esc(m.text)}</pre>`}
      ${m.error?`<p class="ai-warning">${esc(m.error)}</p>`:''}</article>`).join('')}
      ${jobHTML('dialogue')}
      ${d.closed?'<p class="ai-muted">讨论已结束，原句和讨论仍可回看。</p>':`<form class="ai-talk-form"><label class="ai-field"><span>你的解释或纠正</span><textarea name="author" rows="3" placeholder="写下你的想法，或先请 AI 分析这处差异。"></textarea></label><div class="ai-actions"><button type="submit" class="ai-btn ai-primary">${d.messages.length?'核对追问内容':'核对首轮内容'}</button></div></form>`}
      <div class="ai-actions">${btn('discussion-close',d.closed?'继续讨论':'只聊到这','ai-quiet')}${btn('experience-pick','挑选经验','ai-primary')}${btn('discussion-list','全部对稿')}${btn('discussion-delete:'+d.id,'删除讨论','ai-quiet')}</div>`;
    const intent=container.querySelector('.ai-intent [name="intent"]');if(intent)intent.onchange=()=>{const value=intent.value;change(s=>{const x=s.discussions.find(v=>v.id===d.id);if(x)x.intent=value})};
    const f=container.querySelector('.ai-talk-form');if(f)f.onsubmit=e=>{e.preventDefault();const author=f.elements.author.value.trim();if(d.messages.length&&!author){notify('请先写下本轮解释或问题');return}void sendDialogue(author,intent?.value??'').catch(tell)};
  }
  function evidenceOf(d){return d?{discussionId:d.id,chapterId:d.chapterId,beforeId:d.beforeId,afterId:d.afterId,beforeName:d.beforeName,afterName:d.afterName,before:d.before,after:d.after}:null}
  function pickExperience(offline=false,override=null){
    const d=currentDiscussion(),evidence=override??evidenceOf(d);
    const last=[...(d?.messages??[])].reverse().find(m=>m.role==='assistant'&&Array.isArray(m.structured?.suggestions));
    const suggestions=offline?[]:(last?.structured.suggestions??[]).filter(x=>typeof x?.text==='string');
    const candidates=[...suggestions.map(x=>({id:uid(),text:x.text,origin:'作者挑选'})),{id:uid(),text:'',origin:'作者自写'}];
    const dbox=dialog(modalHead(offline?'写离线手记':'挑选本书经验')+`<form>
      <p class="ai-muted">默认不勾选。可改写建议或填写自己的总结，只有勾选的条目会保存。</p>
      <div class="ai-candidates"></div>${btn('candidate-add','＋ 新增自己的总结')}
      <div class="ai-actions"><button type="submit" class="ai-btn ai-primary">保存选中经验</button></div></form>`);
    modalClose(dbox);const list=dbox.el.querySelector('.ai-candidates');
    const draw=()=>{list.innerHTML=candidates.map((c,i)=>`<section class="ai-card" data-candidate="${i}">
      <label class="ai-check"><input type="checkbox" name="selected" ${c.selected?'checked':''}> 保存此条</label>
      ${area('经验正文','text',c.text,3)}${area('适用情境','context',c.context??'',2)}${area('例外','exception',c.exception??'',2)}
      ${evidence?`<label class="ai-check"><input type="checkbox" name="evidence" ${c.useEvidence===false?'':'checked'}> 关联两版原句</label><details><summary>查看来源</summary><pre>${esc(evidence.before||'〔空〕')}\n→\n${esc(evidence.after||'〔空〕')}</pre></details>`:''}
      </section>`).join('')};
    const collect=()=>{for(const el of list.querySelectorAll('[data-candidate]')){const c=candidates[+el.dataset.candidate];for(const k of ['text','context','exception'])c[k]=el.querySelector('[name="'+k+'"]').value;c.selected=el.querySelector('[name="selected"]').checked;c.useEvidence=el.querySelector('[name="evidence"]')?.checked!==false;c.evidence=c.useEvidence?evidence:null}};
    draw();dbox.el.querySelector('[data-ai="candidate-add"]').onclick=()=>{collect();candidates.push({id:uid(),text:'',origin:'作者自写'});draw()};
    dbox.el.querySelector('form').onsubmit=async e=>{e.preventDefault();collect();const chosen=candidates.filter(c=>c.selected&&c.text.trim());if(!chosen.length){notify('未选择有效条目，未新增经验');dbox.close();return}
      const submit=e.target.querySelector('[type="submit"]');submit.disabled=true;
      try{await change(s=>{s.experiences=saveExperiences(s.experiences,chosen)});dbox.close();render();notify('已保存选中的 '+chosen.length+' 条经验，默认仅参考')}catch(err){submit.disabled=false;tell(err)}
    };
  }
  function offlineEvidence(){
    const chapters=book().chapters??[];
    const versions=chapters.flatMap(c=>[{id:c.id+':source',chapterId:c.id,name:c.title+' · 原稿',text:c.source},...(c.versions??[]).map(v=>({...v,id:c.id+':'+v.id,chapterId:c.id})),...(c.working?[{...c.working,id:c.id+':working',chapterId:c.id,name:c.title+' · 当前手改'}]:[])]);
    const opts=(v='')=>'<option value="">手动填写或留空</option>'+versions.map(x=>`<option value="${esc(x.id)}" ${x.id===v?'selected':''}>${esc(x.name)}</option>`).join('');
    const d=dialog(modalHead('离线手记的依据')+`<form><p class="ai-muted">可选择现有版本并填写具体原句，也可直接记录自己的经验。</p>
      <label class="ai-field"><span>改前版本</span><select name="beforeId">${opts()}</select></label>${area('改前原句','before','',3)}
      <label class="ai-field"><span>改后版本</span><select name="afterId">${opts()}</select></label>${area('改后原句','after','',3)}
      <div class="ai-actions"><button type="submit" class="ai-btn ai-primary">填写手记</button></div></form>`);
    modalClose(d);const f=d.el.querySelector('form');
    for(const k of ['before','after'])f.elements[k+'Id'].onchange=()=>{const v=versions.find(x=>x.id===f.elements[k+'Id'].value);if(v)f.elements[k].value=v.text};
    f.onsubmit=e=>{e.preventDefault();const v=formData(d.el),a=versions.find(x=>x.id===v.beforeId),b=versions.find(x=>x.id===v.afterId);
      if(a&&b&&a.chapterId!==b.chapterId){notify('请选择同一章的两个版本');return}
      const evidence=(v.before||v.after)?{before:v.before,after:v.after,beforeId:v.beforeId,afterId:v.afterId,beforeName:a?.name||'作者填写',afterName:b?.name||'作者填写',chapterId:a?.chapterId||b?.chapterId||''}:null;
      d.close();pickExperience(true,evidence);
    };
  }
  function renderExperiences(){
    const list=state().experiences;
    container.innerHTML=heading('写作经验','经验仅属于本书。默认仅供参考，启用后才会列入本书试写预览。')+
      `<div class="ai-actions">${btn('experience-new','＋ 写离线手记','ai-primary')}${btn('discussion-list','查看对稿')}</div>
      ${list.length?list.map(e=>`<article class="ai-card"><div class="ai-row"><span class="ai-tag">${e.enabled?'本书试写可用':'仅参考'}</span><small>${esc(e.origin)} · ${esc(date(e.createdAt))}</small></div>
      <p class="ai-experience-text">${esc(e.text)}</p>
      ${e.context?`<p><strong>适用情境</strong> · ${esc(e.context)}</p>`:''}${e.exception?`<p><strong>例外</strong> · ${esc(e.exception)}</p>`:''}
      ${e.evidence?`<details><summary>查看来源证据</summary><pre>${esc(e.evidence.before||'〔空〕')}\n→\n${esc(e.evidence.after||'〔空〕')}</pre></details>`:''}
      <div class="ai-actions">${btn('experience-toggle:'+e.id,e.enabled?'停用':'启用','ai-primary')}${btn('experience-edit:'+e.id,'改写')}${btn('experience-delete:'+e.id,'删除','ai-quiet')}</div></article>`).join(''):empty('还没有经验。可以离线写手记，也可从对稿中挑选。')}`;
  }
  function editExperience(id){
    const x=state().experiences.find(e=>e.id===id);if(!x)return;
    const d=dialog(modalHead('改写经验')+`<form>${area('经验正文','text',x.text,3)}${area('适用情境','context',x.context,2)}${area('例外','exception',x.exception,2)}
      <div class="ai-actions"><button type="submit" class="ai-btn ai-primary">保存修改</button></div></form>`);
    modalClose(d);d.el.querySelector('form').onsubmit=async e=>{e.preventDefault();const f=formData(d.el);if(!f.text.trim()){notify('请填写经验正文');return}
      await change(s=>{const item=s.experiences.find(v=>v.id===id);if(item)Object.assign(item,{text:f.text.trim(),context:f.context.trim(),exception:f.exception.trim()})});d.close();render();
    };
  }
  function retryDraft(id){
    const r=state().drafts.find(x=>x.id===id);if(!r)return;
    void runDraft(structuredClone(r.blocks),{bookId:book().id,source:r.source,preferred:r.profile.id}).catch(tell);
  }
  function onAction(action){
    const [name,id]=action.split(':');
    if(name==='stop'){jobs.get(id)?.controller.abort();return}
    if(name==='profile-new'){profileForm();return}
    if(name==='profile-edit'){profileForm(id);return}
    if(name==='profile-test'){void profileTest(id);return}
    if(name==='profile-delete'){confirmAction('删除服务','删除后，指定该服务的用途需要重新选择。',async()=>{settings=await json('profiles/'+id,'DELETE');render()});return}
    if(name==='organize-start'){void startOrganize();return}
    if(name==='try-open'){openPanel('try');return}
    if(name==='note-edit'||name==='note-link'){noteEdit(id,name==='note-link');return}
    if(name==='note-focus'){const n=state().annotations.find(x=>x.id===id),at=n?location(n):-1;if(at<0){notify('原句待重新定位');return}const mark=container.querySelector('[data-anchor="'+id+'"]');if(mark){mark.scrollIntoView({block:'center',behavior:'smooth'});mark.classList.add('ai-flash');setTimeout(()=>mark.classList.remove('ai-flash'),1600)}else notify('此处与其他边注重叠，请查看原句');return}
    if(name==='note-remove'){change(s=>{const n=s.annotations.find(x=>x.id===id);if(n){n.dismissed=true;n.hidden=false}});render();return}
    if(name==='cuts-apply'){applySuggestions();return}
    if(name==='draft-copy'){copyDraft(id);return}
    if(name==='draft-retry'){retryDraft(id);return}
    if(name==='draft-record'){const r=state().drafts.find(x=>x.id===id);if(r)recordView(r);return}
    if(name==='discussion-open'){activeDiscussion=id;render();return}
    if(name==='discussion-list'){activeDiscussion='';if(page!=='dialogue')openPanel('dialogue');else render();return}
    if(name==='discussion-close'){const d=currentDiscussion();if(d){change(s=>{const x=s.discussions.find(v=>v.id===d.id);if(x)x.closed=!x.closed});render()}return}
    if(name==='discussion-delete'){confirmAction('删除对稿记录','只删除讨论，原稿、版本与已保存经验保持不变。',async()=>{await change(s=>{s.discussions=s.discussions.filter(x=>x.id!==id)});activeDiscussion='';render()});return}
    if(name==='experience-pick'){pickExperience();return}
    if(name==='experience-open'){offlineEvidence();return}
    if(name==='experience-new'){offlineEvidence();return}
    if(name==='experience-edit'){editExperience(id);return}
    if(name==='experience-toggle'){change(s=>{const x=s.experiences.find(e=>e.id===id);if(x)x.enabled=!x.enabled});render();return}
    if(name==='experience-delete'){confirmAction('删除经验','历史样稿和当时的发送记录保持不变。',async()=>{await change(s=>{s.experiences=s.experiences.filter(e=>e.id!==id)});render()});return}
  }
  container.addEventListener('click',e=>{const el=e.target.closest('[data-ai]');if(el&&container.contains(el)){e.preventDefault();try{onAction(el.dataset.ai)}catch(err){tell(err)}}});
  container.addEventListener('change',e=>{const id=e.target.dataset.hidden;if(id){const checked=e.target.checked;change(s=>{const n=s.annotations.find(x=>x.id===id);if(n)n.hidden=checked})}});
  return {
    openPanel(name,opts={}){navigate(name,opts)},
    openDialogue(opts={}){if(opts.before!==undefined&&opts.before===opts.after){notify('两版没有差异，无需对稿');navigate('dialogue');return}navigate('dialogue',opts)}
  };
}
