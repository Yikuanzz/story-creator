import { uid, clone, newBook, updateDraft, ensureChapters, setCuts, snapshot, exportText, compareText, wordDiff } from './model.js';
import { BookStore, request, getBuffer, removeBuffer } from './store.js';
import { icon, bird } from './icons.js';
import { openDialog } from './dialog.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const $ = selector => document.querySelector(selector);
const btn = (label, action, opts = '') => `<button class="btn ${opts}" data-editor-action="${action}">${label}</button>`;
const navItems = [['draft','草稿','pen'], ['chapters','章节','layers'], ['organize','整理','organize'], ['try','试写','spark'], ['experience','写作经验','idea']];
const app = $('#app');
app.innerHTML = `<div class="shell">
  <aside class="rail"><div class="brand">${bird}<span>扉页</span></div>
    <div class="rail-label">写作工作台</div><nav class="nav" aria-label="工作台"></nav>
    <div class="rail-bottom"><button data-editor-action="models" title="模型设置">${icon('settings')}<span>模型设置</span></button></div>
  </aside>
  <main class="workspace"><header class="topbar"><div class="breadcrumbs"></div><div class="top-actions"></div></header>
    <div class="save-banner" hidden></div><div class="save-banner buffer-warning" hidden>本机临时缓冲空间不足。请保持窗口打开，直到显示已保存。</div>
    <div class="content"><div class="pageview"></div><div class="ai-host" hidden></div></div>
  </main></div><div class="toast-stack" aria-live="polite"></div>`;

let page = 'draft', chapterId = '', aiPage = '', ai = null, focus = false, composing = false;
let editor = null, selectionTimer, config = { desktop: false };
let sessionWrite = Promise.resolve(), sessionId = '';
let lastSelection = { text:'', start:0, end:0, documentId:'draft', revision:0 };
let state = 'new';
const store = new BookStore((next, error) => {
  state = next; renderStatus(error);
  if (next === 'saved' && store.book.id && sessionId !== store.book.id) void rememberBook(store.book.id);
}, ok => { $('.buffer-warning').hidden = ok; });
const book = () => store.book;
const title = () => book().title.trim() || '未命名作品';
const currentChapter = () => book().chapters.find(c => c.id === chapterId);
function notify(message, error = false) {
  const modal = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (modal) {
    const feedback = modal.querySelector('.dialog-feedback');
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    return;
  }
  const node = document.createElement('div');
  node.className = 'toast' + (error ? ' error' : ''); node.textContent = message;
  $('.toast-stack').append(node); setTimeout(() => node.remove(), 4200);
}
function renderStatus(error) {
  const status = $('.save-state'), banner = $('.save-banner');
  if (!status || !banner) return;
  const label = { new:'尚未保存', dirty:'等待保存', saving:'保存中', saved:'已保存', failed:'保存失败' }[state];
  status.className = 'save-state' + (state === 'failed' ? ' failed' : '');
  status.innerHTML = (state === 'saved' ? icon('check') : '') + esc(label);
  banner.hidden = state !== 'failed';
  if (state === 'failed') {
    banner.innerHTML = `<span>保存失败，当前编辑仍在此窗口中。 ${esc(error?.status === 409 ? '作品已在别处更新，请另存副本或重新打开。' : '')}</span>
      ${btn('重试','retry')}${btn('另存文本','rescue')}${btn('另存作品副本','copyBook')}`;
  }
}
function renderChrome() {
  const section = page === 'draft' ? '草稿' : page === 'chapters' ? '章节' : page === 'edit' ? (currentChapter()?.title || '手改') : ({organize:'整理',try:'试写',dialogue:'对稿',experience:'写作经验',models:'模型设置'}[aiPage] || '工作台');
  $('.breadcrumbs').innerHTML = `<button class="book-switch" data-editor-action="books" title="切换或管理作品">${esc(title())} ${icon('down')}</button><span class="crumb-slash">/</span><span class="crumb-page">${esc(section)}</span><span class="save-state" role="status"></span>`;
  $('.book-switch svg').setAttribute('width','13'); $('.book-switch svg').setAttribute('height','13');
  $('.top-actions').innerHTML = ['draft','edit'].includes(page)
    ? `<button class="icon-btn" data-editor-action="focus" title="${focus ? '退出专注' : '专注写作'}" aria-label="${focus ? '退出专注' : '专注写作'}">${icon('focus')}</button>${page === 'draft' ? btn(icon('spark')+' 整理','organize','primary') : btn('保存快照','snapshot','primary')}`
    : page === 'ai' ? btn('← 返回草稿','draft','quiet') : '';
  $('.nav').innerHTML = navItems.map(([id,label,symbol]) => {
    const active = page === id || (id === 'chapters' && page === 'edit') || (page === 'ai' && aiPage === id);
    return `<button data-editor-action="${id}" title="${label}" ${active ? 'class="active" aria-current="page"' : ''}>${icon(symbol)}<span>${label}</span></button>`;
  }).join('');
  const models = $('.rail-bottom button');
  const inSettings = page === 'ai' && aiPage === 'models';
  models.classList.toggle('active', inSettings);
  if (inSettings) models.setAttribute('aria-current', 'page');
  else models.removeAttribute('aria-current');
  document.body.classList.toggle('focus', focus);
  renderStatus(store.error);
}
function showDialog(titleText, html, wide = false) {
  return openDialog(`<header class="dialog-head"><h2 class="dialog-title">${esc(titleText)}</h2><button type="button" class="dialog-close" data-dialog-dismiss aria-label="关闭弹窗">×</button></header>${html}`, wide ? 'wide' : '');
}
function dialogActions(d, actions) {
  d.querySelectorAll('[data-dialog-action]').forEach(el => {
    const fn = actions[el.dataset.dialogAction];
    if (!fn) return;
    el.addEventListener('click', async () => {
      el.disabled = true;
      try { await fn(el); }
      catch (error) { notify(error.message, true); }
      finally { el.disabled = false; }
    });
  });
}
const da = (label, id, primary = false) => `<button class="btn ${primary ? 'primary' : ''}" data-dialog-action="${id}">${label}</button>`;
const actions = html => `<div class="dialog-actions">${html}</div>`;
function rememberCursor() {
  if (!editor || !editor.isConnected) return;
  const next = { documentId: page === 'draft' ? 'draft' : currentChapter()?.working?.id, start: editor.selectionStart, end: editor.selectionEnd, scrollTop: editor.scrollTop };
  if (!next.documentId) return;
  if (JSON.stringify(book().cursor) !== JSON.stringify(next)) {
    book().cursor = next;
    if (book().id || store.dirty || editor.value) store.changed();
  }
}
function getSelection() {
  if (editor?.isConnected) {
    const start = editor.selectionStart, end = editor.selectionEnd;
    return { text: editor.value.slice(start,end), start, end, documentId: page === 'draft' ? 'draft' : currentChapter()?.working?.id, revision: book().draft.revision };
  }
  return lastSelection;
}
function setPage(next, id = '') {
  if (editor?.isConnected) lastSelection = getSelection();
  rememberCursor(); editor = null;
  page = next; chapterId = id; focus = false;
  $('.ai-host').hidden = next !== 'ai'; $('.pageview').hidden = next === 'ai';
  $('.content').scrollTop = 0;
  renderChrome(); if (next !== 'ai') renderPage();
}
function editorPage(isChapter) {
  const chapter = isChapter ? currentChapter() : null;
  if (isChapter && !chapter) { setPage('chapters'); return ''; }
  if (chapter && !chapter.working) chapter.working = { id: uid(), text: chapter.source || '' };
  const text = chapter ? chapter.working.text : book().draft.text;
  return `<div class="writing-layout"><section class="paper">
    <div class="paper-heading"><div><p class="eyebrow">${isChapter ? 'MANUSCRIPT' : 'DRAFT'} · ${isChapter ? '手改稿' : '自由书写'}</p>
    <h1>${esc(chapter ? chapter.title : '草稿')}</h1><div class="paper-rule"></div></div></div>
    ${isChapter ? '' : '<img class="empty-illustration" src="./empty-crane.png" alt="" aria-hidden="true">'}
    <textarea class="editor" aria-label="${isChapter ? '手改正文' : '草稿正文'}" spellcheck="false" placeholder="${isChapter ? '从这里继续写作……' : '在这里落下第一笔……'}"></textarea>
    <footer class="paper-foot"><span class="word-count"></span><div class="actions">
      ${isChapter ? btn('版本','versions','quiet') : btn(icon('cut')+' 在光标处分章','split','quiet')}
      ${isChapter ? btn('对比版本','compare','quiet') : btn('章节','chapters','quiet')}
    </div></footer></section></div>`;
}
function renderPage() {
  const view = $('.pageview');
  if (page === 'draft' || page === 'edit') {
    view.innerHTML = editorPage(page === 'edit');
    editor = view.querySelector('.editor'); if (!editor) return;
    editor.value = page === 'edit' ? currentChapter().working.text : book().draft.text;
    const illustration = view.querySelector('.empty-illustration');
    if (illustration) illustration.hidden = !!editor.value;
    const documentId = page === 'draft' ? 'draft' : currentChapter()?.working?.id;
    const cursor = book().cursor;
    if (cursor?.documentId === documentId) {
      editor.setSelectionRange(Math.min(cursor.start || 0, editor.value.length), Math.min(cursor.end || 0, editor.value.length));
      editor.scrollTop = cursor.scrollTop || 0;
    }
    const count = () => { const n = Array.from(editor.value).length; $('.word-count').textContent = `${n.toLocaleString('zh-CN')} 字符`; };
    count();
    let inputHint = null;
    editor.addEventListener('beforeinput', event => {
      inputHint = { start: editor.selectionStart, end: editor.selectionEnd, type: event.inputType };
    });
    const onInput = () => {
      if (illustration) illustration.hidden = !!editor.value;
      if (page === 'draft') updateDraft(book(), editor.value, inputHint);
      else if (currentChapter()?.working) currentChapter().working.text = editor.value;
      inputHint = null;
      count(); store.changed(); rememberCursor();
    };
    editor.addEventListener('input', onInput);
    editor.addEventListener('compositionstart', () => { composing = true; });
    editor.addEventListener('compositionend', () => { composing = false; onInput(); });
    editor.addEventListener('select', rememberCursor);
    editor.addEventListener('keyup', rememberCursor);
    editor.addEventListener('click', rememberCursor);
    editor.addEventListener('scroll', () => { clearTimeout(selectionTimer); selectionTimer = setTimeout(rememberCursor, 180); });
  } else if (page === 'chapters') renderChapters();
}

function rememberCuts() {
  const b = book();
  b.cutHistory ||= [];
  b.cutHistory.push({ revision: b.draft.revision, cuts: clone(b.cuts), chapters: clone(b.chapters), archivedChapters: clone(b.archivedChapters), pendingCuts: clone(b.pendingCuts) });
  if (b.cutHistory.length > 10) b.cutHistory.shift();
}
function changeCuts(cuts) {
  rememberCuts(); setCuts(book(), cuts); store.changed();
}
function applyCuts(cuts, scope) {
  const b = book();
  if (scope && scope.revision !== b.draft.revision) { notify('草稿已变化，请重新核对章界。', true); return false; }
  const start = scope?.start ?? 0, end = scope?.end ?? b.draft.text.length;
  const incoming = cuts.filter(c => Number.isInteger(c.offset) && c.offset > start && c.offset < end).map(c => ({ id: uid(), title: c.title || '', offset: c.offset }));
  if (!incoming.length) { notify('没有可采用的章界。'); return false; }
  changeCuts([...b.cuts.filter(c => c.offset <= start || c.offset >= end), ...incoming]);
  notify('章界已更新，草稿文字保持不变。'); return true;
}
function splitAtCursor() {
  if (page !== 'draft' || !editor) { setPage('draft'); notify('将光标放到草稿的分章位置。'); return; }
  const offset = editor.selectionStart, b = book();
  if (!offset || offset >= b.draft.text.length) { notify('请将光标放在草稿中间再分章。'); editor.focus(); return; }
  if (b.cuts.some(c => c.offset === offset)) { notify('此处已有章界。'); editor.focus(); return; }
  changeCuts([...b.cuts, { id: uid(), offset, title: '' }]);
  notify('已在光标处分章。'); editor.focus();
}
function renderChapters() {
  const b = book();
  if (!b.chapters.length && b.draft.text.length) { ensureChapters(b); store.changed(); }
  const rows = b.chapters.map((c,i) => {
    const selected = c.versions.find(v => v.id === c.selectedVersionId);
    return `<div class="chapter-row"><div><div class="eyebrow">CHAPTER ${String(i+1).padStart(2,'0')}</div>
      <div class="row-title">${esc(c.title)}</div><div class="muted">${Array.from(c.source).length} 字符 · ${selected ? '已选正文' : '尚未选定正文'} · ${c.versions.length} 个快照</div></div>
      <div class="actions"><button class="btn" data-editor-action="renameChapter" data-id="${esc(c.id)}">命名</button>
      <button class="btn primary" data-editor-action="editChapter" data-id="${esc(c.id)}">手改</button>
      <button class="btn" data-editor-action="versions" data-id="${esc(c.id)}">版本</button></div></div>`;
  }).join('');
  const cuts = b.cuts.map((c,i) => `<div class="chapter-row"><div><span class="badge">章界 ${i+1}</span>
    <div class="muted quote">…${esc(b.draft.text.slice(Math.max(0,c.offset-14),c.offset))} │ ${esc(b.draft.text.slice(c.offset,c.offset+14))}…</div></div>
    <div class="actions"><button class="btn" data-editor-action="moveCut" data-id="${esc(c.id)}">移动</button>
    <button class="btn" data-editor-action="removeCut" data-id="${esc(c.id)}">合并</button></div></div>`).join('');
  const archive = b.archivedChapters.filter(c => c.versions.length || c.working);
  $('.pageview').innerHTML = `<section class="page"><div class="page-heading"><div><p class="eyebrow">CHAPTERS · 原稿切点</p><h1>章节</h1></div>
    <div class="actions">${btn('导出正文','export')}${btn('连续阅读','read')}${btn(icon('cut')+' 返回草稿分章','draft','primary')}</div></div>
    ${rows || '<div class="empty-state"><h2>章节还没有开始</h2><p class="muted">先写下草稿，再把光标放在需要分章的位置。</p></div>'}
    ${cuts ? '<div class="page-heading" style="margin-top:32px"><div><p class="eyebrow">BOUNDARIES</p><h2>章界</h2></div></div>'+cuts : ''}
    ${b.pendingCuts.length ? `<h2>待定位章界</h2><p class="muted">原章界附近的文字已改变。请在原稿中重新选择位置。</p>${b.pendingCuts.map(c=>`<div class="chapter-row"><div><span>${esc(c.title||'章界')} · ${esc(c.reason)}</span><div class="muted quote">${esc(c.anchor?.before||'')} │ ${esc(c.anchor?.after||'')}</div></div><button class="btn" data-editor-action="relinkCut" data-id="${esc(c.id)}">重新定位</button></div>`).join('')}` : ''}
    <div class="actions" style="margin-top:18px">${btn(icon('undo')+' 撤销章界调整','undoCut','quiet')}</div>
    ${archive.length ? `<h2>待确认归属的旧章</h2><p class="muted">重分章保留旧版本。可查看后复制到新章，再指定正文。</p>${archive.map(c => `<div class="chapter-row"><span>${esc(c.title)}</span><button class="btn" data-editor-action="archive" data-id="${esc(c.id)}">查看旧章</button></div>`).join('')}` : ''}
  </section>`;
}
function renameChapter(id) {
  const c = book().chapters.find(x => x.id === id); if (!c) return;
  const d = showDialog('命名章节', `<label class="form-field">章节名<input maxlength="100" value="${esc(c.title)}"></label>`+actions(da('取消','cancel')+da('保存','save',true)));
  dialogActions(d, { cancel:()=>d.close(), save:()=>{ const v=d.querySelector('input').value.trim(); if (!v) { notify('请填写章节名。',true); d.querySelector('input').focus(); return; } c.title=v; const cut=book().cuts.find(x=>x.id===c.startCutId); if(cut) cut.title=v; store.changed(); d.close(); renderPage(); renderChrome(); } });
}
function moveCut(id, pending=false) {
  const b = book(), cut = (pending?b.pendingCuts:b.cuts).find(c=>c.id===id); if (!cut) return;
  const d = showDialog(pending?'重新定位章界':'移动章界', `<p class="muted">在原稿中点击或用方向键放置光标，核对前后文字后确认。旧章版本会保留。</p>
    <label class="form-field">原稿 · 选择章界位置<textarea class="field cut-picker" readonly rows="10"></textarea></label>
    <div class="eyebrow">章界前后</div><div class="preview quote"></div>`+actions(da('取消','cancel')+da('确认章界','save',true)),true);
  const input=d.querySelector('textarea'), preview=d.querySelector('.preview');
  input.value=b.draft.text;
  const initial=pending?Math.min(cut.offset,input.value.length):cut.offset;
  input.setSelectionRange(initial,initial);
  const show=()=>{ const n=input.selectionStart; preview.textContent=input.value.slice(Math.max(0,n-60),n)+' │ '+input.value.slice(n,n+60); };
  for(const event of ['click','keyup','select']) input.addEventListener(event,show);
  show();
  const lines=input.value.slice(0,initial).split('\n').length-1;
  input.scrollTop=Math.max(0,(lines-3)*30);
  dialogActions(d,{cancel:()=>d.close(),save:()=>{ const n=input.selectionStart; if(n<=0||n>=b.draft.text.length||b.cuts.some(c=>c.id!==id&&c.offset===n)) { notify('请选择有效且未使用的位置。',true); return; }
    if(pending) {
      changeCuts([...b.cuts,{...cut,offset:n}]);
      b.pendingCuts=b.pendingCuts.filter(c=>c.id!==id);store.changed();
    } else changeCuts(b.cuts.map(c=>c.id===id?{...c,offset:n}:c));
    d.close(); renderPage(); }});
}
function undoCut() {
  const b=book(), last=b.cutHistory?.at(-1);
  if (!last) { notify('没有可撤销的章界调整。'); return; }
  if(last.revision!==b.draft.revision) { notify('草稿已修改，无法直接恢复旧章界。请手工调整。',true); return; }
  b.cutHistory.pop();
  // Preserve versions created after the chapter operation.
  const newer=[...b.chapters,...b.archivedChapters].filter(c=>c.working||c.versions.length);
  Object.assign(b,clone(last));
  for(const c of newer) {
    const existing=[...b.chapters,...b.archivedChapters].find(x=>x.id===c.id);
    if(!existing) b.archivedChapters.push(c);
    else {
      for(const v of c.versions) if(!existing.versions.some(x=>x.id===v.id)) existing.versions.push(v);
      if(c.working) {
        if(existing.working && existing.working.text!==c.working.text && !existing.versions.some(v=>v.text===existing.working.text)) snapshot(existing,'撤销前的手改',existing.working.text);
        existing.working=c.working;
      }
      if(c.selectedVersionId && existing.versions.some(v=>v.id===c.selectedVersionId)) existing.selectedVersionId=c.selectedVersionId;
    }
  }
  store.changed(); renderPage(); notify('已撤销章界调整。');
}
function openChapter(id) { setPage('edit',id); }
function saveSnapshot(chapter, name) {
  if(!chapter?.working) return null;
  const v=snapshot(chapter,name,chapter.working.text); store.changed(); return v;
}
function snapshotDialog() {
  const c=currentChapter(); if(!c) return;
  const d=showDialog('保存命名快照',`<label class="form-field">快照名称<input maxlength="100" value="手改 ${c.versions.length+1}"></label>`+actions(da('取消','cancel')+da('保存快照','save',true)));
  dialogActions(d,{cancel:()=>d.close(),save:()=>{saveSnapshot(c,d.querySelector('input').value.trim());d.close();notify('快照已保存。');}});
}
function versionsDialog(id, archived=false) {
  const c=(archived?book().archivedChapters:book().chapters).find(x=>x.id===id); if(!c) return;
  const d=showDialog(archived?'旧章 · '+c.title:'版本 · '+c.title,'<div class="version-list"></div>'+actions(da('关闭','close')),true);
  function draw() {
    const list=d.querySelector('.version-list');
    list.innerHTML=`<p class="muted">${archived?'此章的原章界已变化，正文不会自动导出。':'快照保留当时的文字。指定正文后，继续手改不会改变已选正文。'}</p>
      ${!archived?`<div class="actions">${da('空白另起','blank')}${da('从原稿另起','source')}${da('对比版本','compare')}${book().archivedChapters.length?da('从旧章取稿','recover'):''}</div>`:''}
      ${c.versions.map(v=>`<div class="version-row"><div><div class="row-title">${esc(v.name)}</div><div class="muted">${esc(v.kind)} · ${esc(new Date(v.createdAt).toLocaleString('zh-CN'))} ${c.selectedVersionId===v.id?' · 当前正文':''}</div></div>
        <div class="actions"><button class="btn" data-version="${esc(v.id)}" data-op="view">查看</button>
        ${archived?'':`<button class="btn" data-version="${esc(v.id)}" data-op="branch">另起手改</button><button class="btn" data-version="${esc(v.id)}" data-op="select">${c.selectedVersionId===v.id?'撤回正文':'指定正文'}</button>`}</div></div>`).join('') || '<p class="muted">还没有命名快照。</p>'}
      ${archived && c.working ? `<div class="version-row"><span>旧手改稿</span><button class="btn" data-version="working" data-op="view">查看</button></div>`:''}`;
    list.querySelectorAll('[data-op]').forEach(el=>el.addEventListener('click',()=>{
      const v=el.dataset.version==='working'?c.working:c.versions.find(x=>x.id===el.dataset.version); if(!v) return;
      if(el.dataset.op==='view') { const vdlg=showDialog(v.name||'旧手改稿','<div class="preview quote"></div>'+actions(da('关闭','close'))); vdlg.querySelector('.preview').textContent=v.text; dialogActions(vdlg,{close:()=>vdlg.close()}); }
      if(el.dataset.op==='select') { c.selectedVersionId=c.selectedVersionId===v.id?null:v.id; store.changed(); draw(); }
      if(el.dataset.op==='branch') { branch(c,v.text); d.close(); openChapter(c.id); }
    }));
    dialogActions(list,{blank:()=>{branch(c,'');d.close();openChapter(c.id);},source:()=>{branch(c,c.source);d.close();openChapter(c.id);},compare:()=>{d.close();compareDialog(c);},recover:()=>{
      const candidates=book().archivedChapters.flatMap(old=>[
        ...old.versions.map(v=>({name:old.title+' · '+v.name,text:v.text})),
        ...(old.working?[{name:old.title+' · 手改稿',text:old.working.text}]:[])
      ]);
      const p=showDialog('从旧章取稿',candidates.length?`<label class="form-field">旧稿<select class="field">${candidates.map((v,i)=>`<option value="${i}">${esc(v.name)}</option>`).join('')}</select></label><div class="preview quote"></div>`:'<p class="muted">旧章没有可用的手改稿或快照。</p>',true);
      const select=p.querySelector('select');
      if(select) {const show=()=>{p.querySelector('.preview').textContent=candidates[Number(select.value)].text;};select.addEventListener('change',show);show();}
      p.insertAdjacentHTML('beforeend',actions(da('取消','cancel')+(select?da('另起手改','use',true):'')));
      dialogActions(p,{cancel:()=>p.close(),use:()=>{branch(c,candidates[Number(select.value)].text);p.close();d.close();openChapter(c.id);}});
    }});
  }
  draw(); dialogActions(d,{close:()=>d.close()});
}
function branch(c,text) {
  if(c.working && !c.versions.some(v=>v.text===c.working.text)) snapshot(c,'另起前的手改',c.working.text);
  c.working={id:uid(),text}; store.changed();
}
function openAI(name, options = {}) {
  if (!ai) { notify('AI 模块尚未加载。',true); return; }
  if (name === 'dialogue') ai.openDialogue(options);
  else ai.openPanel(name,options);
  aiPage=name; setPage('ai');
}
function compareDialog(chapter) {
  const c=chapter || currentChapter(); if(!c) return;
  const versions=[{id:'source',name:'原稿',text:c.source}, ...c.versions];
  if(c.working) versions.push({...c.working,name:'当前手改'});
  if(versions.length<2) { notify('请先创建另一版。'); return; }
  const options=versions.map(v=>`<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('');
  const d=showDialog('对比版本 · '+c.title,`<div class="diff-grid">
    <label class="form-field">改前<select class="field" data-side="before">${options}</select></label>
    <label class="form-field">改后<select class="field" data-side="after">${options}</select></label></div>
    <div class="diff-result"></div>`+actions(da('手动配对','pair')+da('关闭','close')),true);
  const left=d.querySelector('[data-side="before"]'), right=d.querySelector('[data-side="after"]');
  right.value=versions.at(-1).id;
  const chosen=()=>[versions.find(v=>v.id===left.value),versions.find(v=>v.id===right.value)];
  function discuss(before,after) {
    const [a,b]=chosen(); d.close();
    openAI('dialogue',{before,after,beforeName:a.name,afterName:b.name,beforeId:a.id,afterId:b.id,chapterId:c.id,intent:''});
  }
  function draw() {
    const [a,b]=chosen(), diff=compareText(a.text,b.text), out=d.querySelector('.diff-result');
    if(diff.identical) { out.innerHTML='<p class="muted">两版文字完全相同，没有差异。</p>'; return; }
    const changes=diff.pairs.filter(p=>!('same' in p));
    let n=0;
    out.innerHTML=`<p class="muted">共 ${changes.length} 处变化。可选择一处讨论，也可手动重新配对。</p><div class="diff-grid">
      ${diff.pairs.map(p=>{
        if('same' in p) return `<div class="diff-col">${esc(p.same)}</div><div class="diff-col">${esc(p.same)}</div>`;
        const w=wordDiff(p.before,p.after), i=n++;
        const mark=(parts,cls)=>parts.map(t=>t.changed?`<mark class="${cls}">${esc(t.text)}</mark>`:esc(t.text)).join('');
        return `<div class="diff-col">${mark(w.before,'removed') || '<span class="muted">（无文字）</span>'}</div>
          <div class="diff-col">${mark(w.after,'added') || '<span class="muted">（无文字）</span>'}<div><button class="btn quiet" data-change="${i}">讨论此处 →</button></div></div>`;
      }).join('')}</div>`;
    out.querySelectorAll('[data-change]').forEach(el=>el.addEventListener('click',()=>{const p=changes[Number(el.dataset.change)];discuss(p.before,p.after);}));
  }
  left.addEventListener('change',draw); right.addEventListener('change',draw); draw();
  dialogActions(d,{close:()=>d.close(),pair:()=>{
    const [a,b]=chosen(); const p=showDialog('手动配对','<p class="muted">在两侧分别选中文字。纯新增或删除可留空一侧。</p><div class="diff-grid"><label class="form-field">改前<textarea class="field" rows="8" readonly></textarea></label><label class="form-field">改后<textarea class="field" rows="8" readonly></textarea></label></div>'+actions(da('取消','cancel')+da('讨论选区','go',true)),true);
    const areas=p.querySelectorAll('textarea'); areas[0].value=a.text;areas[1].value=b.text;
    dialogActions(p,{cancel:()=>p.close(),go:()=>{
      const t=Array.from(areas,x=>x.value.slice(x.selectionStart,x.selectionEnd));
      if(!t[0]&&!t[1]) {notify('请至少选择一侧文字。');return;}
      p.close();discuss(t[0],t[1]);
    }});
  }});
}
function readingDialog() {
  const result=exportText(book());
  const d=showDialog('连续阅读',result.included.length ? result.included.map(c=>`<section class="panel-section"><h3>${esc(c.title)}</h3><div class="quote">${esc(c.text)}</div></section>`).join('')+(result.skipped.length?`<p class="muted">未选正文：${esc(result.skipped.join('、'))}</p>`:'') : '<p class="muted">还没有选定正文。请在章节的版本列表中指定正文。</p>',true);
  d.insertAdjacentHTML('beforeend',actions(da('关闭','close'))); dialogActions(d,{close:()=>d.close()});
}
function download(filename, content, type='text/plain;charset=utf-8') {
  const url=URL.createObjectURL(new Blob([content],{type}));
  const a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),3000);
}
async function writeFile(filename, content, format='txt') {
  if(config.desktop) {
    const result=await request('/api/export',{method:'POST',body:JSON.stringify({filename,content,format})});
    return result.saved;
  }
  download(filename,content,format==='md'?'text/markdown;charset=utf-8':'text/plain;charset=utf-8');return true;
}
const safeName=()=>title().replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,100);
function exportDialog() {
  const d=showDialog('导出正文',`<label class="form-field">格式<select class="field"><option value="txt">UTF-8 纯文本</option><option value="md">Markdown</option></select></label><div class="export-info"></div><div class="preview"></div>`+actions(da('取消','cancel')+da('保存文件','save',true)),true);
  const format=d.querySelector('select'), save=d.querySelector('[data-dialog-action="save"]');
  function draw() {
    const r=exportText(book(),format.value==='md');
    d.querySelector('.export-info').textContent=`导出 ${r.included.length} 章。`+(r.skipped.length?`跳过未选正文：${r.skipped.join('、')}。`:'');
    d.querySelector('.preview').textContent=r.text||'尚无已选正文。请先在章节版本中指定正文。';
    save.disabled=!r.included.length;
  }
  format.addEventListener('change',draw);draw();
  dialogActions(d,{cancel:()=>d.close(),save:async()=>{
    const r=exportText(book(),format.value==='md');if(!r.included.length)return;
    save.disabled=true;
    try {if(await writeFile(safeName()+'.'+format.value,r.text,format.value)) {d.close();notify('正文已导出。');}}
    catch(e){notify('导出失败：'+e.message,true);} finally {save.disabled=false;}
  }});
}
function rememberBook(id) {
  sessionId=id;
  sessionWrite=sessionWrite.catch(()=>{}).then(()=>request('/api/session',{method:'PUT',body:JSON.stringify({lastBookId:id})})).catch(()=>{});
  return sessionWrite;
}
async function save() {
  if(!book().id && !store.dirty) store.changed();
  return store.flush();
}
async function updateBook(mutator, id) {
  if(!id || id===book().id) {
    mutator(book()); store.changed(); return true;
  }
  for(let attempt=0;attempt<4;attempt++) {
    const result=await request('/api/books/'+encodeURIComponent(id));
    if(id===book().id) { mutator(book());store.changed();return true; }
    mutator(result.book);
    try {
      await request('/api/books/'+encodeURIComponent(id),{method:'PUT',body:JSON.stringify({version:result.version,book:result.book})});return true;
    } catch(e) { if(e.status!==409||attempt===3) throw e; }
  }
  return false;
}
function installBook(b,version) {
  store.load(b,version); editor=null;chapterId='';focus=false;page='draft';
  const lastChapter=b.chapters?.find(c=>c.working?.id===b.cursor?.documentId);
  if(lastChapter) {page='edit';chapterId=lastChapter.id;}
  lastSelection={text:'',start:0,end:0,documentId:'draft',revision:b.draft?.revision||0};
  $('.ai-host').hidden=true;$('.pageview').hidden=false;
  renderChrome();renderPage();
}
async function openBook(id) {
  if(id===book().id) return true;
  rememberCursor();
  if(!await store.flush()) {notify('当前作品尚未保存，请先重试或另存。',true);return false;}
  try {
    const result=await request('/api/books/'+encodeURIComponent(id));
    const buffer=getBuffer(id);
    if(buffer && buffer.version===result.version) {
      installBook(buffer.book,result.version);store.changed();notify('已恢复上次未保存的编辑。');
    } else {
      installBook(result.book,result.version);
      if(buffer) notify('发现较早的本地缓冲，请在作品管理中查看。',true);
    }
    await rememberBook(id);return true;
  } catch(e) {notify('打开失败：'+e.message,true);return false;}
}
async function newBlankBook(name) {
  rememberCursor();
  if(!await store.flush()) {notify('当前作品尚未保存，请先重试或另存。',true);return false;}
  const b=newBook();b.title=name.trim();
  try {
    const result=await request('/api/books',{method:'POST',body:JSON.stringify(b)});
    installBook(result.book,result.version);await rememberBook(result.book.id);return true;
  } catch(e){notify('新建失败：'+e.message,true);return false;}
}
async function booksDialog() {
  const d=showDialog('作品',`<div class="actions">${da('新建作品','new',true)}${da('改当前书名','rename')}</div><div class="book-list"><p class="muted">正在读取作品…</p></div>`+actions(da('关闭','close')));
  async function list() {
    try {
      const books=await request('/api/books');
      const list=d.querySelector('.book-list');
      list.innerHTML=books.length?books.map(b=>`<div class="book-row"><div><div class="row-title">${esc(b.title||'未命名作品')}</div><div class="muted">${esc(new Date(b.updatedAt).toLocaleString('zh-CN'))}</div></div>
        <button class="btn" data-book-id="${esc(b.id)}" ${b.id===book().id?'disabled':''}>${b.id===book().id?'当前作品':'打开'}</button>
        ${getBuffer(b.id)?`<button class="btn" data-buffer-id="${esc(b.id)}">恢复缓冲副本</button>`:''}</div>`).join(''):'<p class="muted">还没有保存的作品。</p>';
      list.querySelectorAll('[data-book-id]').forEach(el=>el.addEventListener('click',async()=>{el.disabled=true;if(await openBook(el.dataset.bookId))d.close();else el.disabled=false;}));
      list.querySelectorAll('[data-buffer-id]').forEach(el=>el.addEventListener('click',async()=>{const buffer=getBuffer(el.dataset.bufferId);if(!buffer)return;
        if(await copyToNewBook(buffer.book)) {removeBuffer(el.dataset.bufferId);d.close();}}));
    } catch(e){d.querySelector('.book-list').textContent='读取失败：'+e.message;}
  }
  dialogActions(d,{close:()=>d.close(),new:()=>{d.close();nameDialog(true);},rename:()=>{d.close();nameDialog(false);}});
  await list();
}
function nameDialog(isNew) {
  const d=showDialog(isNew?'新建作品':'修改书名',`<label class="form-field">书名（可留空）<input maxlength="100" value="${esc(isNew?'':book().title)}" placeholder="未命名作品"></label>`+actions(da('取消','cancel')+da(isNew?'创建':'保存','save',true)));
  dialogActions(d,{cancel:()=>d.close(),save:async()=>{
    const v=d.querySelector('input').value;
    if(isNew) {if(await newBlankBook(v))d.close();}
    else {book().title=v.trim();store.changed();renderChrome();d.close();}
  }});
  d.querySelector('input').focus();
}
async function copyToNewBook(source) {
  if(store.dirty && !await store.flush()) {
    // The original remains untouched when saving the independent copy.
  }
  const copy=clone(source);copy.id='';copy.title=(copy.title||'未命名作品')+'（副本）';
  try {
    const result=await request('/api/books',{method:'POST',body:JSON.stringify(copy)});
    installBook(result.book,result.version);await rememberBook(result.book.id);notify('已保存为独立作品副本。');return true;
  }catch(e){notify('另存失败：'+e.message,true);return false;}
}
async function rescue() {
  const b=book();
  const text=[b.title||'未命名作品','草稿',b.draft.text,...[...b.chapters,...b.archivedChapters].flatMap(c=>[
    c.title,...(c.working?[c.working.text]:[]),...c.versions.map(v=>v.name+'\n'+v.text)
  ])].join('\n\n');
  try {await writeFile(safeName()+'-恢复.txt',text);notify('恢复文本已交给保存。');}catch(e){notify('另存失败：'+e.message,true);}
}
document.addEventListener('click',async event=>{
  const el=event.target.closest('[data-editor-action]');if(!el)return;
  const a=el.dataset.editorAction, id=el.dataset.id;
  if(a==='draft'||a==='chapters') {
    if(page!==a) setPage(a);
    editor?.focus({preventScroll:true});
    return;
  }
  if(a==='focus') {focus=!focus;renderChrome();editor?.focus();return;}
  if(['organize','try','experience','models'].includes(a)) {
    if(page!=='ai'||aiPage!==a) openAI(a);
    return;
  }
  if(a==='books') {await booksDialog();return;}
  if(a==='split') {splitAtCursor();return;}
  if(a==='editChapter') {openChapter(id);return;}
  if(a==='renameChapter') {renameChapter(id);return;}
  if(a==='versions') {versionsDialog(id||chapterId);return;}
  if(a==='archive') {versionsDialog(id,true);return;}
  if(a==='moveCut') {moveCut(id);return;}
  if(a==='relinkCut') {moveCut(id,true);return;}
  if(a==='removeCut') {changeCuts(book().cuts.filter(c=>c.id!==id));renderPage();notify('已合并相邻章节，旧版本保留。');return;}
  if(a==='undoCut') {undoCut();return;}
  if(a==='snapshot') {snapshotDialog();return;}
  if(a==='compare') {compareDialog(currentChapter());return;}
  if(a==='export') {exportDialog();return;}
  if(a==='read') {readingDialog();return;}
  if(a==='retry') {await store.flush();return;}
  if(a==='rescue') {await rescue();return;}
  if(a==='copyBook') {await copyToNewBook(book());return;}
});
window.workbenchFlush=async()=>{rememberCursor();return store.flush();};
window.addEventListener('pagehide',()=>{if(store.dirty)store.buffer();});
window.addEventListener('beforeunload',event=>{if(store.dirty){store.buffer();event.preventDefault();event.returnValue='';}});
document.addEventListener('keydown',event=>{
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s') {
    event.preventDefault();
    if (event.isComposing) return;
    const modal = event.target.closest('dialog');
    if (modal) {
      modal.querySelector('[data-dialog-action="save"], button[type="submit"]')?.click();
      return;
    }
    if (page === 'ai' && aiPage === 'models') {
      $('.ai-settings-form [type="submit"]')?.click();
      return;
    }
    void save();
  }
});
async function start() {
  renderChrome();
  $('.shell').inert = true;
  $('.pageview').innerHTML = '<p role="status" class="loading-book">正在打开作品…</p>';
  try {config=await request('/api/config');}catch{/* Browser mode remains available. */}
  try {
    const session=await request('/api/session');
    const books=await request('/api/books');
    const id=session.lastBookId || books[0]?.id;
    if(id) {
      const result=await request('/api/books/'+encodeURIComponent(id));
      const buffer=getBuffer(id);
      if(buffer && buffer.version===result.version) {installBook(buffer.book,result.version);store.changed();notify('已恢复上次未保存的编辑。');}
      else installBook(result.book,result.version);
      await rememberBook(id);
    } else {
      const buffer=getBuffer('');
      if(buffer) {installBook(buffer.book,buffer.version);store.changed();notify('已恢复未命名草稿。');}
    }
  }catch(e){notify('本地服务暂不可用，输入将保留在当前窗口。',true);}
  if (!editor) renderPage();
  $('.shell').inert = false;
  try {
    const module=await import('./ai.js');
    ai=module.mountAI($('.ai-host'),{getBook:book,updateBook,getSelection,notify,openPanel:openAI,applyCuts,save});
  }catch(e){console.warn('AI module unavailable',e);}
}
void start();
