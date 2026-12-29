import {aiState,uid,sourceRange,checkRange,resolveProfile,blocksToMessages,visibleText,parseOrganization,mergeAnnotations,selectExperiences,experienceText,saveExperiences,TASKS,TYPES,uniqueOffset} from './ai-core.mjs';
import {ensureChapters} from './model.js';
import {openDialog} from './dialog.js';
import {editProfile} from './profile.js';

const esc = v => String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stamp = () => new Date().toISOString();
const date = v => v ? new Date(v).toLocaleString('zh-CN',{hour12:false}) : '';
const block = (label,text,optional=false) => ({label,text:text??'',enabled:true,optional});
const btn = (action,label,cls='') => `<button type="button" data-ai="${action}" class="ai-btn ${cls}">${label}</button>`;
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
  if (!stream || res.headers.get('Content-Type')?.includes('application/json')) {
    const result = await res.json();
    if (result.text) onDelta(result.text);
    if (result.error) throw Error(result.error);
    if (!result.text?.trim()) throw Error('服务没有返回正文');
    return;
  }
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
  const el=openDialog(html,'ai-modal');
  return {el,close:()=>el.close()};
}
const modalHead = title => `<header class="dialog-head"><h2 class="dialog-title">${title}</h2><button type="button" class="dialog-close" data-ai="close" aria-label="关闭弹窗">×</button></header>`;
function modalClose(d){d.el.querySelector('[data-ai="close"]')?.addEventListener('click',d.close)}
function formData(el){return Object.fromEntries(new FormData(el.querySelector('form')).entries())}
const ORG_PROMPT = '整理以下原文。只输出 JSON 对象 {"annotations":[{"type":"情节|设定候选|写法|读者感受|暂不揭晓","quote":"逐字引用原文中唯一的一段","text":"建议或解释"}],"cuts":[{"quote":"切点之前的唯一原句","title":"下一章标题","reason":"分章理由"}]}。同一原句可有多个不同类型的边注。推测标为候选，不改原文。不要在末尾设切点。没有建议时返回空数组。';
const DRAFT_PROMPT = '根据提供的范围试写小说正文，遵守本次要求和已选上下文。只输出样稿正文，保留作者未要求揭晓的内容。';
const TALK_PROMPT = '围绕两版的实际差异讨论。区分文字变化、可能得失和动机推测，作者纠正时认真核对原句。只输出 JSON {"change":"文字变化","tradeoff":"可能得失","hypothesis":"动机推测，标明不确定","question":"向作者提出的问题","suggestions":[{"text":"可供作者挑选的经验"}]}。不要将推测当作作者结论。';

export function mountAI(container,{getBook,updateBook,getSelection,save=async()=>true,notify=()=>{},openPanel=()=>{},applyCuts=()=>{}}) {
  container.classList.add('ai-workspace');
  let page='', settings={profiles:[],default:'',overrides:{}}, activeDiscussion='';
  const jobs = new Map(), replies = new WeakMap();
  const book=()=>getBook();
  const state=()=>aiState(book());
  const change=(fn,id=book().id)=>updateBook(b=>fn(aiState(b),b),id);
  const tell = error => notify(error?.message ?? String(error), true);
  async function loadSettings(){settings=await json('settings');return settings}
  let modelsLoading = false, modelsError = '';
  async function refreshModels() {
    if (modelsLoading) return;
    modelsLoading = true;
    modelsError = '';
    render();
    try {
      await loadSettings();
    } catch (error) {
      modelsError = error.message;
    } finally {
      modelsLoading = false;
      if (page === 'models') render();
    }
  }
  function render(){
    if(!book())return;
    container.dataset.page=page;
    if(page==='models')renderModels();
    if(page==='organize')renderOrganize();
    if(page==='try')renderTry();
    if(page==='dialogue')renderDialogue();
    if(page==='experience')renderExperiences();
  }
  function navigate(name, opts = {}) {
    page = name;
    if (name === 'dialogue' && opts.before !== undefined) createDiscussion(opts);
    else if (name === 'dialogue') activeDiscussion = opts.id ?? '';
    if (name === 'models' && !modelsLoading) void refreshModels();
    else render();
  }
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
    const origin = page, discussion = activeDiscussion;
    await loadSettings();
    if (origin !== page || container.hidden || bookId !== book().id || document.querySelector('dialog[open]') ||
        (task === 'dialogue' && discussion !== activeDiscussion) || currentJob(task)) return;
    let temp=preferred, chosen=resolveProfile(settings,task,temp), snapshot=null;
    const d=dialog(modalHead('核对发送内容')+`<div class="preview-service">
      <label class="ai-field"><span>本次服务</span><select name="profile"><option value="">按用途设置</option>${settings.profiles.map(p=>`<option value="${esc(p.id)}">${esc(p.name)} · ${esc(p.model)}</option>`).join('')}</select></label>
      ${btn('add-service','添加服务')}</div>
      <div class="ai-target"></div><label class="ai-check"><input type="checkbox" name="stream" checked> 分段显示输出</label><div class="ai-blocks"></div>
      <details><summary>查看完整发送文本</summary><pre class="ai-payload"></pre></details>
      <p class="ai-warning ai-preview-warning"></p><footer class="ai-actions">${btn('cancel','取消','ai-quiet')}${btn('send','确认并发送','ai-primary')}</footer>`);
    modalClose(d);d.el.querySelector('[data-ai="cancel"]').onclick=d.close;
    const target=d.el.querySelector('.ai-target'), list=d.el.querySelector('.ai-blocks'), payload=d.el.querySelector('.ai-payload'), warning=d.el.querySelector('.ai-preview-warning'), send=d.el.querySelector('[data-ai="send"]');
    const draw = () => {
      list.innerHTML = blocks.map((b,i) => {
        const rows = Math.min(8, Math.max(2, b.text.split('\n').length, Math.ceil(b.text.length/45)));
        const field = `<textarea data-text="${i}" aria-label="${esc(b.label)}" ${b.enabled?'':'disabled'} rows="${rows}">${esc(b.text)}</textarea>`;
        if (!i) return `<details class="ai-block"><summary>${esc(b.label)} · 查看或编辑提示词</summary>${field}</details>`;
        if (b.optional && !b.text) return '';
        return `<div class="ai-block">
          <label>${b.optional?`<input type="checkbox" data-toggle="${i}" ${b.enabled?'checked':''}>`:''}${esc(b.label)}${b.optional?' · 可取消':''}</label>
          ${field}</div>`;
      }).join('');
    };
    const refresh=()=>{
      chosen=resolveProfile(settings,task,temp);
      target.className='ai-target '+(chosen?.kind==='remote'?'ai-remote':'');
      target.textContent=chosen?`${chosen.kind==='remote'?'将离开本机':'本机服务'} · ${chosen.name} / ${chosen.model} · ${chosen.baseUrl}`:'请选择本次服务，或添加一个新服务。';
      payload.textContent=blocksToMessages(blocks).map(m=>m.content).join('\n\n');
      const stale=source?.documentId==='draft' && !isCurrentSource(source);
      const missing = blocks.find(b=>!b.optional && !b.text.trim());
      warning.textContent = missing ? '请补全「'+missing.label+'」后再发送。' :
        stale ? '原稿已变化，请核对快照中的文字。' : '共 '+payload.textContent.length+' 字符，请移除需要保密的内容。';
      warning.classList.toggle('ai-warning',!!missing || stale);
      send.disabled=!chosen||!!missing||!blocksToMessages(blocks).length;
    };
    draw();refresh();
    const picker=d.el.querySelector('[name="profile"]');
    if (preferred) {
      if (!settings.profiles.some(p=>p.id===preferred)) picker.add(new Option('原服务已移除，请重新选择', preferred));
      picker.value = preferred;
    }
    picker.onchange=e=>{temp=e.target.value;refresh()};
    d.el.querySelector('[data-ai="add-service"]').onclick = () => profileForm(null, profile => {
      picker.add(new Option(profile.name + ' · ' + profile.model, profile.id));
      picker.value = temp = profile.id;
      refresh();
      picker.focus();
    });
    list.oninput=e=>{const el=e.target;if(el.dataset.text!==undefined)blocks[+el.dataset.text].text=el.value;if(el.dataset.toggle!==undefined){blocks[+el.dataset.toggle].enabled=el.checked;el.closest('.ai-block').querySelector('textarea').disabled=!el.checked}refresh()};
    send.onclick=()=>{if(!chosen||!send.isConnected)return; snapshot={profile:{...chosen},messages:blocksToMessages(blocks),blocks:structuredClone(blocks),stream:d.el.querySelector('[name="stream"]').checked};send.disabled=true;d.close();onConfirm(snapshot)};
  }
  function currentJob(task) {
    return [...jobs.values()].find(j => j.bookId === book().id && j.task === task &&
      (task !== 'dialogue' || j.discussionId === activeDiscussion));
  }

  function updateJobView(job) {
    if (container.hidden || book().id !== job.bookId) return;
    if (job.task === 'draft' && page === 'try') renderDraftResults();
    if (job.task === 'organize' && page === 'organize') renderOrganize();
    if (job.task === 'dialogue' && page === 'dialogue' && job.discussionId === activeDiscussion) renderDialogue();
  }

  async function run(task, blocks, meta, done) {
    if (currentJob(task)) return notify('请先等本次生成结束，或点击停止。');
    try {
      await preview(task, blocks, async snap => {
        const id = uid(), controller = new AbortController();
        const job = {id, bookId:meta.bookId, discussionId:meta.discussionId, controller, task,
          model:snap.profile.model, stream:snap.stream, started:performance.now(), text:''};
        jobs.set(id, job);
        if (task === 'dialogue') replies.delete(currentDiscussion());
        updateJobView(job);
        let error = '', frame = 0;
        const timer = setInterval(() => paintJob(job), 1000);
        try {
          await streamRequest(snap.profile, snap.messages, controller.signal, delta => {
            if (!delta) return;
            job.firstMs ??= Math.round(performance.now() - job.started);
            job.text += delta;
            if (!frame) frame = requestAnimationFrame(() => {
              frame = 0;
              paintJob(job);
            });
          }, snap.stream);
        } catch (e) {
          error = controller.signal.aborted ? (job.text ? '已停止，保留未完成内容' : '已停止，尚未收到正文') : e.message;
        } finally {
          clearInterval(timer);
          cancelAnimationFrame(frame);
        }
        const timing = {elapsedMs:Math.round(performance.now() - job.started)};
        if (snap.stream && job.firstMs != null) timing.firstMs = job.firstMs;
        try {
          await done({text:job.text, error, snapshot:snap, id, timing});
        } catch (e) {
          tell(e);
        } finally {
          jobs.delete(id);
          updateJobView(job);
        }
      }, {source:meta.source, bookId:meta.bookId, preferred:meta.preferred});
    } catch (e) { tell(e); }
  }

  function timingText(timing) {
    if (!Number.isFinite(timing?.elapsedMs)) return '';
    const format = ms => ms < 1000 ? ms+' ms' : (ms/1000).toFixed(1)+' 秒';
    const first = Number.isFinite(timing.firstMs) ? ' · <span class="ai-duration">首段 '+format(timing.firstMs)+'</span>' : '';
    return first+' · <span class="ai-duration">用时 '+format(timing.elapsedMs)+'</span>';
  }

  function jobProgress(job) {
    const elapsed = Math.floor((performance.now()-job.started)/1000);
    const status = job.text ? '已收到 '+job.text.length+' 字符' : job.stream ? '等待首段输出' : '等待完整回复';
    return status + ' · ' + elapsed + ' 秒';
  }

  function paintJob(job) {
    if (container.hidden) return;
    const live = container.querySelector('[data-job="' + job.id + '"]');
    if (!live) return;
    const status = live.closest('.ai-progress').querySelector('[data-progress]');
    status.textContent = jobProgress(job);
    if (job.task !== 'draft' || !job.text) return;
    if (!live.firstChild) live.append(document.createTextNode(''));
    const next = job.text.slice(live.firstChild.length);
    if (next) live.firstChild.appendData(next);
  }

  function jobHTML(task) {
    const job = currentJob(task);
    if (!job) return '';
    return `<section class="ai-card ai-progress">
      <div class="ai-row"><strong>${esc(TASKS[task])}中</strong>${btn('stop:'+job.id,'停止')}</div>
      <small>${esc(job.model)}</small>
      <div data-progress>${jobProgress(job)}</div>
      <pre data-job="${job.id}">${task==='draft'?esc(job.text):''}</pre>
    </section>`;
  }
  const connectionChecks = new Map();
  let routingEdits = {};

  function renderModels() {
    const header = heading('模型设置', '密钥由 Windows 凭据管理器保管。');
    if (modelsLoading || modelsError) {
      container.innerHTML = header + `<div class="model-empty" role="status">${modelsLoading
        ? '正在读取服务配置…'
        : `<p>${esc(modelsError)}</p>${btn('profile-refresh', '重新读取')}`}</div>`;
      return;
    }
    const { profiles = [], overrides, default: defaultId } = settings;
    if (!profiles.length && !Object.values(overrides ?? {}).some(Boolean)) {
      container.innerHTML = header + `<section class="model-empty">
        <h3>连接第一个文本模型</h3>
        <p>选择本机服务或兼容 OpenAI 的接口，用于整理、试写和对稿。</p>
        <div class="model-section-head">${btn('profile-new','＋ 添加服务','ai-primary')}</div>
      </section>`;
      return;
    }
    const active = profiles.find(profile => profile.id === defaultId);
    const options = (id, fallback) => `<option value="">${esc(fallback)}</option>
      ${id && !profiles.some(p => p.id === id) ? `<option value="${esc(id)}" selected>原服务已移除 · 请重选</option>` : ''}
      ${profiles.map(p => `<option value="${esc(p.id)}" ${p.id === id ? 'selected' : ''}>${esc(p.name)} · ${esc(p.model)}</option>`).join('')}`;
    const cards = profiles.map(p => {
      const check = connectionChecks.get(p.id);
      const id = esc(p.id);
      return `<article class="model-card ${p.id === defaultId ? 'model-card-active' : ''}">
        <div class="model-card-head"><h4>${esc(p.name)}</h4><span class="ai-tag">${p.kind === 'remote' ? '远程' : '本机'}</span>
          ${p.id === defaultId ? '<span class="ai-tag model-default">默认</span>' : ''}</div>
        <div class="model-detail"><strong>${esc(p.model)}</strong><span>${esc(p.baseUrl)}</span><span>${p.hasKey ? '已保存密钥' : '无密钥'}</span></div>
        <div class="model-card-actions">
          ${p.id !== defaultId ? btn('profile-default:' + id, '设为默认') : ''}
          ${btn('profile-test:' + id, '测试连接')}
          ${btn('profile-edit:' + id, '编辑', 'ai-quiet')}
          ${btn('profile-delete:' + id, '删除', 'ai-quiet model-danger')}
        </div>
        <p class="model-check ${check?.error ? 'model-danger' : ''}" data-check="${id}" role="status">${esc(check?.message ?? '')}</p>
      </article>`;
    }).join('');
    const routing = Object.entries(TASKS).filter(([key]) => key !== 'research' || overrides?.research);
    container.innerHTML = header +
      `<div class="model-layout">
        <section aria-labelledby="model-connections">
          <header class="model-section-head"><h3 id="model-connections">服务连接</h3>${btn('profile-new', '＋ 添加服务', 'ai-primary')}</header>
          ${cards || empty('请添加服务，然后重新分配已移除的模型。')}
        </section>
        <section class="model-routing" aria-labelledby="model-routing">
          <header class="model-section-head"><h3 id="model-routing">用途分配</h3></header>
          <form class="ai-settings-form">
            <label class="ai-field"><span>默认服务</span><select name="default">${options(defaultId, '未设置')}</select></label>
            ${routing.map(([key, label]) => `<label class="ai-field"><span>${label}</span><select name="${key}">${options(overrides?.[key], active ? '跟随默认 · ' + active.name : '跟随默认 · 未设置')}</select></label>`).join('')}
            <div class="ai-actions"><button type="submit" class="ai-btn ai-primary" disabled>保存分配</button>
              <button type="button" data-reset-routing class="ai-btn ai-quiet" hidden>撤销更改</button></div>
            <p class="model-check" role="status"></p>
          </form>
        </section>
      </div>`;

    for (const [id, check] of connectionChecks) {
      const button = container.querySelector(`[data-ai="profile-test:${CSS.escape(id)}"]`);
      if (button && check.pending) button.disabled = true;
    }
    const form = container.querySelector('.ai-settings-form');
    if (!form) return;
    const submit = form.querySelector('[type="submit"]');
    const reset = form.querySelector('[data-reset-routing]');
    reset.onclick = () => { routingEdits = {}; renderModels(); };
    const status = form.querySelector('[role="status"]');
    const assignments = () => Object.fromEntries(new FormData(form));
    const initial = assignments();
    form.onchange = () => {
      const selected = profiles.find(p => p.id === form.elements.default.value);
      const fallback = selected ? '跟随默认 · ' + selected.name : '跟随默认 · 未设置';
      for (const [key] of routing) {
        const option = form.elements[key].options[0];
        if (option.textContent !== fallback) option.textContent = fallback;
      }
      routingEdits = Object.fromEntries(Object.entries(assignments()).filter(([key, value]) => value !== initial[key]));
      submit.disabled = !Object.keys(routingEdits).length;
      reset.hidden = submit.disabled;
      status.textContent = submit.disabled ? '' : '有未保存的分配';
    };
    for (const [key, value] of Object.entries(routingEdits)) {
      const input = form.elements.namedItem(key);
      if (input && [...input.options].some(option => option.value === value)) input.value = value;
    }
    form.onchange();
    form.onsubmit = async event => {
      event.preventDefault();
      const { default: nextDefault, ...nextOverrides } = assignments();
      await persistRouting(nextDefault, nextOverrides, false);
    };
  }
  let savingRouting = false;
  async function persistRouting(defaultId, overrides, onlyDefault) {
    if (savingRouting) return;
    savingRouting = true;
    const layout = container.querySelector('.model-layout');
    const status = layout.querySelector('.model-routing [role="status"]');
    layout.inert = true;
    status.textContent = '保存中…';
    try {
      settings = await json('settings', 'PUT', {default:defaultId, overrides});
      if (onlyDefault) delete routingEdits.default;
      else routingEdits = {};
      if (page === 'models') renderModels();
      notify(onlyDefault ? '已更新默认服务' : '用途分配已保存');
    } catch (error) {
      status.textContent = error.message;
      status.classList.add('model-danger');
    } finally {
      savingRouting = false;
      layout.inert = false;
    }
  }

  function profileForm(id, afterSave) {
    const profile = settings.profiles.find(item => item.id === id);
    editProfile({
      profile,
      offerDefault: !id && !settings.default,
      discover: async (data, signal) => (await api('discover', 'POST', data, signal)).json(),
      save: data => json(id ? 'profiles/' + id : 'profiles', id ? 'PUT' : 'POST', data),
      onSaved(result, checkedMs) {
        settings = result;
        connectionChecks.delete(id);
        const saved = id ? result.profiles.find(p=>p.id===id) : result.profiles.at(-1);
        if (saved && Number.isFinite(checkedMs)) {
          connectionChecks.set(saved.id, {message:'连接成功 · '+checkedMs+' ms'});
        }
        if (afterSave) afterSave(saved);
        else {
          if (page === 'models') render();
          notify('服务配置已保存');
        }
      },
    });
  }
  async function profileTest(id){
    if (connectionChecks.get(id)?.pending) return;
    const check = {pending:true, message:'正在发送固定测试文字…', error:false};
    connectionChecks.set(id, check);
    const update = () => {
      if (connectionChecks.get(id) !== check) return;
      const button = container.querySelector(`[data-ai="profile-test:${CSS.escape(id)}"]`);
      const status = container.querySelector(`[data-check="${CSS.escape(id)}"]`);
      if (button) button.disabled = check.pending;
      if (status) {
        status.textContent = check.message;
        status.classList.toggle('model-danger', check.error);
      }
    };
    update();
    try {
      const result = await json('test', 'POST', {profileId:id});
      check.message = Number.isFinite(result.elapsedMs) ? `连接成功 · ${result.elapsedMs} ms` : '连接成功';
    } catch (error) {
      check.message = error.message;
      check.error = true;
    } finally {
      check.pending = false;
      update();
    }
  }
  function confirmAction(title,text,action){
    const d=dialog(modalHead(title)+`<p>${esc(text)}</p><div class="ai-actions">${btn('cancel','取消','ai-quiet')}${btn('confirm','确认','ai-primary')}</div>`);
    modalClose(d);d.el.querySelector('[data-ai="cancel"]').onclick=d.close;
    const confirm = d.el.querySelector('[data-ai="confirm"]');
    confirm.onclick = async () => {
      confirm.disabled = true;
      try {
        const result = await action();
        if (result === false) return;
        d.close();
        if (typeof result === 'string') notify(result);
      } catch(e) { tell(e); }
      finally { confirm.disabled = false; }
    };
  }
  async function startOrganize(){
    try{
      const source=findSource(), origin=book();
      if(!await save())throw Error('请先保存当前作品');
      if (origin!==book() || page!=='organize' || container.hidden) return;
      const bookId=book().id;
      await run('organize',[block('整理要求',ORG_PROMPT),block('原文',source.text)],{bookId,source},async result=>{
        const parsed=parseOrganization(result.text,source);
        await change((s,b)=>{
          s.runs??=[];s.runs.unshift({id:result.id,kind:'organize',source,raw:result.text,error:result.error||parsed.error||'',createdAt:stamp(),model:result.snapshot.profile.name,timing:result.timing});
          if(result.error||parsed.error)return;
          for(const n of parsed.annotations)if(n.anchor&&b.draft.revision!==source.revision){n.anchor.status='unlocated';n.start=null;n.end=null;n.status='旧稿待定位'}
          s.annotations=mergeAnnotations(s.annotations,parsed.annotations);
          s.cutSuggestions={source,cuts:parsed.cuts};
        },bookId);
      });
    }catch(e){tell(e)}
  }
  function markedDraft() {
    const text = book().draft.text, edges = [];
    for (const n of state().annotations) {
      const start = location(n);
      if (n.dismissed || start < 0 || !n.quote) continue;
      edges.push({at:start, id:n.id, open:true}, {at:start+n.quote.length, id:n.id, open:false});
    }
    // Split only at quote boundaries so overlapping notes share one clickable span.
    edges.sort((a,b)=>a.at-b.at);
    const active = new Set();
    let pos = 0, out = '';
    for (const edge of edges) {
      if (pos < edge.at) {
        const part = esc(text.slice(pos,edge.at));
        const ids = [...active];
        out += ids.length ? `<mark data-anchor="${esc(ids.join(' '))}" class="${active.has(selectedNote)?'ai-flash':''}"><span role="button" tabindex="0" class="note-anchor" data-ai="note-select:${esc(ids[0])}" title="${ids.length>1?'点击切换重叠边注':'查看边注'}">${part}</span></mark>` : part;
      }
      if (edge.open) active.add(edge.id);
      else active.delete(edge.id);
      pos = edge.at;
    }
    return out + esc(text.slice(pos));
  }

  const cutSelections = new WeakMap();
  let selectedNote = '';

  function renderOrganize() {
    const s = state(), draft = book().draft?.text ?? '', notes = s.annotations.filter(n=>!n.dismissed);
    const cs = s.cutSuggestions, valid = cs && isCurrentSource(cs.source), running = currentJob('organize');
    if (cs && !cutSelections.has(cs)) cutSelections.set(cs, new Set());
    const selected = getSelection?.();
    const selection = selected?.documentId === 'draft' && selected.end > selected.start;
    const scope = selection ? '整理选区 · ' + selected.text.length : '整理整稿 · ' + draft.length;
    const error = s.runs?.[0]?.error;
    const controls = draft.trim() ? `<button type="button" class="ai-btn ai-primary" data-ai="organize-start" ${running?'disabled':''}>${running?'正在整理…':scope+' 字符'}</button>
      ${btn('try-open','去试写','ai-quiet')}` : goWrite;
    const cuts = cs?.cuts.length ? `<section class="cut-panel">
      <h3>建议切点 · ${cs.cuts.length}</h3>
      ${valid?'':'<p class="ai-warning">原稿已变化，请重新整理后采用。</p>'}
      ${cs.cuts.map(c=>`<label class="ai-cut"><input type="checkbox" data-cut="${esc(c.id)}" ${valid && c.valid && cutSelections.get(cs).has(c.id)?'checked':''} ${valid && c.valid?'':'disabled'}><span><strong>${esc(c.title||'下一章')}</strong> · ${esc(c.reason)}<small>在「${esc(c.quote)}」之后 ${c.valid?'':' · 无法定位'}</small></span></label>`).join('')}
      ${valid?btn('cuts-apply','采用切点','ai-primary'):''}</section>` : '';
    container.innerHTML = heading('整理建议',draft.trim()?'点击原稿中的标记查看边注。勾选并确认切点后，才会调整章界。':'先写一段草稿，再选中片段或整理整稿。') +
      `<div class="ai-actions">${controls}
      ${cuts?btn('jump-cuts','建议切点 · '+cs.cuts.length):''}
      ${notes.length?btn('jump-notes','边注 · '+notes.length):''}</div>
      ${jobHTML('organize')}
      ${error && !running?`<p role="alert" class="ai-warning">上次整理未应用 · ${esc(error)}</p>`:''}
      ${(s.runs??[]).length?`<details class="ai-history"><summary>整理记录 · ${s.runs.length}</summary>${s.runs.map(r=>`<details><summary>${esc(date(r.createdAt))} · ${esc(r.model)}${timingText(r.timing)} ${r.error?'· 未应用':''}</summary><p>${esc(r.error)}</p><pre>${esc(r.raw)}</pre></details>`).join('')}</details>`:''}
      ${draft.trim() || notes.length || cs ? `<div class="ai-organize">
      <section class="ai-manuscript"><h3>原稿</h3><div class="ai-prose">${draft?markedDraft():'暂无原稿'}</div></section>
      <aside class="ai-notes">
      ${cuts}
      <h3 class="notes-title">边注 · ${notes.length}</h3>
      ${notes.length?notes.map(n=>`<article tabindex="-1" class="ai-note ${n.type==='暂不揭晓'?'ai-red':''} ${selectedNote===n.id?'note-selected':''}" data-note="${esc(n.id)}">
        <div class="ai-row"><strong>${esc(n.type)}</strong><span class="ai-tag">${location(n)<0?'待定位':esc(n.status)}</span></div>
        <p>${esc(n.text)}</p><blockquote>${esc(n.quote)}</blockquote>
        <div class="ai-actions">${location(n)>=0?btn('note-focus:'+n.id,'定位'):''}${btn('note-edit:'+n.id,'修改')}${btn('note-link:'+n.id,location(n)<0?'重新定位':'重连')}${btn('note-remove:'+n.id,'移除','ai-quiet')}</div>
        ${n.type==='暂不揭晓'?`<label class="ai-check"><input type="checkbox" data-hidden="${esc(n.id)}" ${n.hidden?'checked':''}> 试写时隐藏这段原句</label>`:''}
      </article>`).join(''):empty(cs?'本次整理没有边注。':'整理后，可在这里核对边注和建议切点。')}</aside></div>` : ''}`;
    updateCutAction();
  }

  function updateCutAction() {
    const button = container.querySelector('[data-ai="cuts-apply"]');
    if (!button) return;
    const count = container.querySelectorAll('[data-cut]:checked').length;
    button.textContent = count ? '采用 '+count+' 个切点' : '请先勾选切点';
    button.disabled = !count || !isCurrentSource(state().cutSuggestions.source);
  }

  function highlightNote(id, toText) {
    selectedNote = id;
    let first;
    for (const mark of container.querySelectorAll('[data-anchor]')) {
      const match = mark.dataset.anchor.split(' ').includes(id);
      mark.classList.toggle('ai-flash', match);
      if (match) first ??= mark.firstElementChild;
    }
    for (const note of container.querySelectorAll('[data-note]')) {
      const match = note.dataset.note === id;
      note.classList.toggle('note-selected', match);
      const target = toText ? first : note;
      if (match && target) {
        target.scrollIntoView({block:toText?'center':'nearest'});
        target.focus({preventScroll:true});
      }
    }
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
      else{if(!f.text.trim())return notify('请填写边注内容。',true);change(s=>{const x=s.annotations.find(a=>a.id===id);Object.assign(x,{type:f.type,text:f.text,status:'作者修订'})})}
      d.close();render();
    };
  }
  function applySuggestions(){
    const cs=state().cutSuggestions;if(!cs)return;
    if(!isCurrentSource(cs.source)){notify('原稿已变化，请重新整理');return}
    const ids=[...container.querySelectorAll('[data-cut]:checked')].map(e=>e.dataset.cut);
    const cuts=cs.cuts.filter(c=>c.valid&&ids.includes(c.id)).map(c=>({offset:c.offset,title:c.title||'新章'}));
    if(!cuts.length){notify('请先选中有效切点');return}
    const existing = book().cuts.filter(c => c.offset > cs.source.start && c.offset < cs.source.end).length;
    confirmAction('采用建议切点',`将在整理范围内采用 ${cuts.length} 个切点。${existing ? '这会替换范围内原有的 '+existing+' 个章界。' : ''}可在章节页核对或撤销。`,async()=>{
      if (state().cutSuggestions !== cs) { notify('建议已更新，请重新选择切点。', true); return false; }
      const applied=await applyCuts(cuts,{start:cs.source.start,end:cs.source.end,revision:cs.source.revision});
      if(applied===false)return false;
      await change(s=>{s.cutSuggestions=null});render();return '已更新章界，可在章节页核对。';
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
  // Unsent inputs belong to this open book only. Never include them in exports or snapshots.
  const tryInputs = new WeakMap();
  const goWrite = '<button type="button" class="ai-btn ai-primary" data-editor-action="draft">去写草稿</button>';

  function renderTry() {
    const origin = book(), sources = availableSources(), exps = selectExperiences(state().experiences);
    const inputs = tryInputs.get(origin) ?? {skipped:new Set()};
    tryInputs.set(origin, inputs);
    const selection = sources.find(s => s.key === 'selection');
    const signature = selection && [selection.documentId, selection.start, selection.end, selection.revision].join('/');
    if (signature && inputs.selection !== signature) inputs.source = 'selection';
    inputs.selection = signature;
    const options = sources.map(s => `<option value="${esc(s.key)}">${esc(s.label)} · ${s.text.length} 字符</option>`);
    const formHTML = `<form class="ai-try-form">
      <label class="ai-field"><span>试写起点</span><select name="source">${options.join('')}</select></label>
      <div class="ai-source-preview"></div>
      ${area('本次写作要求','instruction',inputs.instruction,4)}
      <label class="ai-field"><span>观察角度</span><select name="perspective"><option>读者</option><option>角色</option><option>作者</option></select></label>
      <details class="try-options" ${inputs.open ? 'open' : ''}><summary>前文与写作意图${inputs.context || inputs.intent ? ' · 已填写' : '（选填）'}</summary>
        ${area('前文或设定','context',inputs.context,3)}${area('写作意图','intent',inputs.intent,2)}
      </details>
      ${exps.length ? `<fieldset><legend>本次使用的经验</legend>${exps.map(e=>`<label class="ai-cut"><input type="checkbox" name="experience" value="${esc(e.id)}" ${inputs.skipped.has(e.id)?'':'checked'}><span>${esc(e.text)}</span></label>`).join('')}</fieldset>` : ''}
      <div class="ai-actions"><button type="submit" class="ai-btn ai-primary">核对试写内容</button></div></form>`;
    container.innerHTML = heading('选段试写','选好原文，写下要求。发送前可以逐项核对，生成的样稿会单独保存。') +
      `<div class="try-layout">${sources.length ? formHTML : empty('先写一段文字，再回来试写。<div class="ai-actions">'+goWrite+'</div>')}
      <section class="try-results" aria-label="样稿记录"></section></div>`;
    renderDraftResults();
    if (!sources.length) return;
    const form = container.querySelector('.ai-try-form'), select = form.elements.source;
    if (sources.some(s=>s.key===inputs.source)) select.value = inputs.source;
    if (inputs.perspective) form.elements.perspective.value = inputs.perspective;
    const details = form.querySelector('.try-options');
    details.ontoggle = () => {
      inputs.open = details.open;
      details.querySelector('summary').textContent = '前文与写作意图' + (inputs.context || inputs.intent ? ' · 已填写' : '（选填）');
    };
    const show = () => {
      const s = sources.find(x=>x.key===select.value);
      form.querySelector('.ai-source-preview').innerHTML = `<details><summary>查看起点原文</summary><pre>${esc(s.text)}</pre></details>`;
    };
    select.onchange = show;
    show();
    form.oninput = form.onchange = () => {
      for (const field of ['source','instruction','perspective','context','intent']) inputs[field] = form.elements[field].value;
      inputs.skipped = new Set([...form.querySelectorAll('[name="experience"]:not(:checked)')].map(el=>el.value));
    };
    form.onsubmit = async e => {
      e.preventDefault();
      const f = new FormData(form), s = sources.find(x=>x.key===f.get('source'));
      try {
        checkRange(s);
        if (!await save()) throw Error('请先保存当前作品');
        if (origin !== book() || !form.isConnected || container.hidden) return;
        const perspective=f.get('perspective'), notes=state().annotations;
        const visible=t=>visibleText(t,notes,perspective);
        const blocks=[block('试写要求',DRAFT_PROMPT),block('起点',visible(s.text)),block('本次指令',visible(f.get('instruction')||''),true),block('观察角度',perspective,true),block('前文与设定',visible(f.get('context')||''),true),block('写作意图',visible(f.get('intent')||''),true)];
        for(const id of f.getAll('experience')){const x=exps.find(v=>v.id===id);if(x)blocks.push(block('本书经验',visible(experienceText(x)),true))}
        await runDraft(blocks,{bookId:origin.id,source:s});
      } catch(err) { tell(err); }
    };
  }

  function renderDraftResults() {
    const running = currentJob('draft'), submit = container.querySelector('.ai-try-form [type="submit"]');
    if (submit) {
      submit.disabled = !!running;
      submit.textContent = running ? '正在试写…' : '核对试写内容';
    }
    const drafts = state().drafts;
    container.querySelector('.try-results').innerHTML = `<h3>样稿记录 · ${drafts.length}</h3>${jobHTML('draft')}
      ${drafts.length?drafts.map(d=>`<article class="ai-card"><div class="ai-row"><strong>${esc(d.name)}</strong><span class="ai-tag">${d.error?'未完成':'已生成'}</span></div>
      <small>${esc(d.profile.name)} / ${esc(d.profile.model)}${timingText(d.timing)}</small>
      ${d.error?`<p class="ai-warning">${esc(d.error)}</p>`:''}<pre class="ai-output">${esc(d.text||'没有收到文字')}</pre>
      <div class="ai-actions">${d.text?.trim()?btn('draft-copy:'+d.id,'选段转为手改'):''}${btn('draft-retry:'+d.id,'重新试写')}${btn('draft-record:'+d.id,'来源与发送记录','ai-quiet')}</div></article>`).join(''):running?'':empty('试写后，可在这里查看样稿、重试或转为手改。')}`;
  }
  async function runDraft(blocks,meta){
    await run('draft',blocks,meta,async result=>{
      const record={id:result.id,name:'试写 '+date(stamp()),text:result.text,error:result.error,source:meta.source,profile:result.snapshot.profile,blocks:result.snapshot.blocks,messages:result.snapshot.messages,createdAt:stamp(),timing:result.timing};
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
    await run('dialogue',dialogueBlocks({...d,intent},author),{bookId,discussionId},async result=>{
      const parsed=talkResult(result.text);
      await change(s=>{const x=s.discussions.find(v=>v.id===discussionId);if(!x)return;
        if(author.trim())x.messages.push({role:'user',text:author,createdAt:stamp()});
        x.messages.push({role:'assistant',text:result.text,structured:parsed,error:result.error,profile:result.snapshot.profile,messages:result.snapshot.messages,createdAt:stamp(),timing:result.timing});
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
      <h3>讨论</h3>${d.messages.map(m=>`<article class="ai-message"><div class="ai-eyebrow">${m.role==='user'?'作者原话':'AI · 建议与推测'+timingText(m.timing)}</div>
      ${m.structured?`<dl>${[['change','文字变化'],['tradeoff','可能得失'],['hypothesis','动机推测'],['question','待讨论']].filter(([k])=>m.structured[k]).map(([k,label])=>`<dt>${label}</dt><dd>${esc(m.structured[k])}</dd>`).join('')}</dl>`:`<pre>${esc(m.text)}</pre>`}
      ${m.error?`<p class="ai-warning">${esc(m.error)}</p>`:''}</article>`).join('')}
      ${jobHTML('dialogue')}
      ${d.closed?'<p class="ai-muted">讨论已结束，原句和讨论仍可回看。</p>':`<form class="ai-talk-form"><label class="ai-field"><span>你的解释或纠正</span><textarea name="author" rows="3" placeholder="写下你的想法，或先请 AI 分析这处差异。"></textarea></label><div class="ai-actions"><button type="submit" class="ai-btn ai-primary">${d.messages.length?'核对追问内容':'核对首轮内容'}</button></div></form>`}
      <div class="ai-actions">${btn('discussion-close',d.closed?'继续讨论':'只聊到这','ai-quiet')}${btn('experience-pick','挑选经验','ai-primary')}${btn('discussion-list','全部对稿')}${btn('discussion-delete:'+d.id,'删除讨论','ai-quiet')}</div>`;
    const intent = container.querySelector('.ai-intent [name="intent"]');
    intent.oninput = () => {
      change(s=>{const x=s.discussions.find(v=>v.id===d.id);if(x)x.intent=intent.value});
      container.querySelector('.ai-intent summary').textContent = intent.value ? '作者意图 · 已填写' : '作者意图';
    };
    const f = container.querySelector('.ai-talk-form');
    if (!f) return;
    if (currentJob('dialogue')) {
      f.hidden = true;
      return;
    }
    f.elements.author.value = replies.get(d) ?? '';
    f.elements.author.oninput = () => replies.set(d, f.elements.author.value);
    f.onsubmit = e => {
      e.preventDefault();
      const author = f.elements.author.value.trim();
      if (d.messages.length && !author) {
        notify('请先写下本轮解释或问题');
        f.elements.author.focus();
        return;
      }
      void sendDialogue(author,intent.value).catch(tell);
    };
  }
  function evidenceOf(d){return d?{discussionId:d.id,chapterId:d.chapterId,beforeId:d.beforeId,afterId:d.afterId,beforeName:d.beforeName,afterName:d.afterName,before:d.before,after:d.after}:null}
  function pickExperience(offline=false,override=null){
    const d=offline ? null : currentDiscussion(),evidence=override??evidenceOf(d);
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
    draw();dbox.el.querySelector('[data-ai="candidate-add"]').onclick=()=>{collect();candidates.push({id:uid(),text:'',origin:'作者自写'});draw();list.lastElementChild.querySelector('textarea').focus()};
    dbox.el.querySelector('form').onsubmit=async e=>{e.preventDefault();collect();const chosen=candidates.filter(c=>c.selected);
      const missing = candidates.findIndex(c=>c.selected&&!c.text.trim());
      if (!chosen.length || missing >= 0) {
        notify(missing >= 0 ? '请填写已勾选条目的经验正文。' : '请勾选要保存的条目。', true);
        const field = missing >= 0 ? list.children[missing].querySelector('textarea') : list.querySelector('[name="selected"]');
        field.focus();
        return;
      }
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
  function onAction(action,control){
    const [name,id]=action.split(':');
    if(name==='stop'){jobs.get(id)?.controller.abort();return}
    if(name==='profile-refresh'){void refreshModels();return}
    if(name==='profile-new'){profileForm();return}
    if(name==='profile-edit'){profileForm(id);return}
    if(name==='profile-default'){
      void persistRouting(id, settings.overrides, true);
      return;
    }
    if(name==='profile-test'){void profileTest(id);return}
    if(name==='profile-delete'){
      const profile = settings.profiles.find(p => p.id === id);
      if (!profile) return;
      const uses = Object.entries(TASKS).filter(([key]) => settings.overrides?.[key] === id).map(([, label]) => label);
      if (settings.default === id) uses.unshift('默认服务');
      const impact = uses.length ? '删除后需要重新分配 ' + uses.join('、') + '。' : '';
      confirmAction('删除服务', `将移除「${profile.name}」及其保存的密钥。${impact}`, async()=>{
        settings=await json('profiles/'+id,'DELETE');
        connectionChecks.delete(id);
        render();
      });
      return;
    }
    if(name==='organize-start'){void startOrganize();return}
    if(name==='jump-notes'||name==='jump-cuts') {
      const target = container.querySelector(name==='jump-notes'?'.notes-title':'.cut-panel');
      target.tabIndex = -1;
      target.scrollIntoView({block:'start'});
      target.focus({preventScroll:true});
      return;
    }
    if(name==='note-select') {
      const ids = control.closest('[data-anchor]').dataset.anchor.split(' ');
      highlightNote(ids[(ids.indexOf(selectedNote)+1)%ids.length], false);
      return;
    }
    if(name==='try-open'){openPanel('try');return}
    if(name==='note-edit'||name==='note-link'){noteEdit(id,name==='note-link');return}
    if(name==='note-focus'){highlightNote(id,true);return}
    if(name==='note-remove'){
      confirmAction('移除这条边注？','原稿会保留。相同原句和类型的建议在下次整理时也会被忽略。',async()=>{
        await change(s=>{const n=s.annotations.find(x=>x.id===id);if(n){n.dismissed=true;n.hidden=false}});
        if (selectedNote===id) selectedNote='';
        render();
      });
      return;
    }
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
  container.addEventListener('click',e=>{const el=e.target.closest('[data-ai]');if(el&&container.contains(el)){e.preventDefault();try{onAction(el.dataset.ai,el)}catch(err){tell(err)}}});
  container.addEventListener('keydown',e=>{
    if (!e.isComposing && e.target.matches('.note-anchor') && ['Enter',' '].includes(e.key)) {
      e.preventDefault();
      e.target.click();
    }
  });
  container.addEventListener('change',e=>{
    const cut = e.target.dataset.cut;
    if (cut) {
      const selected = cutSelections.get(state().cutSuggestions);
      if (e.target.checked) selected.add(cut);
      else selected.delete(cut);
      updateCutAction();
    }
    const id=e.target.dataset.hidden;
    if(id){const checked=e.target.checked;change(s=>{const n=s.annotations.find(x=>x.id===id);if(n)n.hidden=checked})}
  });
  return {
    openPanel(name,opts={}){navigate(name,opts)},
    openDialogue(opts={}){if(opts.before!==undefined&&opts.before===opts.after){notify('两版没有差异，无需对稿');navigate('dialogue');return}navigate('dialogue',opts)}
  };
}
