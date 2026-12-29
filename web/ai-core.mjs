// Pure functions shared by the workbench and its isolated tests.
export const MAX_SOURCE = 24000;
export const TYPES = ['情节', '设定候选', '写法', '读者感受', '暂不揭晓'];
export const TASKS = {organize:'整理分章', draft:'试写', dialogue:'对稿', research:'素材聊天'};
export const uid = () => globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
export function aiState(book) {
  const state=book.ai ??= {};
  for(const key of ['annotations','drafts','discussions','experiences']) state[key]??=[];
  return state;
}
export function uniqueOffset(text, quote) {
  if (!quote || typeof quote !== 'string') return -1;
  const i = text.indexOf(quote);
  return i < 0 || text.indexOf(quote, i+1) !== -1 ? -1 : i;
}
export function sourceRange(draft, selection) {
  const text = draft?.text ?? '';
  if (selection?.documentId === 'draft' && selection.end > selection.start) {
    const {start,end} = selection;
    if (start < 0 || end > text.length || text.slice(start,end) !== selection.text) throw Error('选区已变化，请重新选择');
    return {text:text.slice(start,end),start,end,revision:draft.revision,documentId:'draft'};
  }
  return {text,start:0,end:text.length,revision:draft?.revision,documentId:'draft'};
}
export function checkRange(source) {
  if (!source.text.trim()) throw Error('请先写入或选择文字');
  if (source.text.length > MAX_SOURCE) throw Error('本次范围超过 24,000 字符，请缩小选区。未发送任何内容。');
  return source;
}
export function resolveProfile(settings, task, temporary) {
  const id = temporary || settings.overrides?.[task] || settings.default;
  return settings.profiles?.find(p => p.id === id) ?? null;
}
export function matchModels(models, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return models;
  const terms = needle.split(/\s+/);
  const exact = [], prefix = [], others = [];
  for (const model of models) {
    const id = model.toLowerCase();
    if (!terms.every(term => id.includes(term))) continue;
    if (id === needle) exact.push(model);
    else if (id.startsWith(terms[0])) prefix.push(model);
    else others.push(model);
  }
  return [...exact, ...prefix, ...others];
}
export function blocksToMessages(blocks) {
  const content = blocks.filter(b=>b.enabled !== false && b.text.trim()).map(b=>'【'+b.label+'】\n'+b.text).join('\n\n');
  return content ? [{role:'user',content}] : [];
}
export function visibleText(text, annotations, perspective='读者') {
  if (perspective === '作者') return text;
  const secrets = (annotations ?? []).filter(n => n.type === '暂不揭晓' && n.hidden && n.quote).map(n=>n.quote).sort((a,b)=>b.length-a.length);
  for (const secret of secrets) text = text.split(secret).join('〔已隐藏〕');
  return text;
}
export function parseOrganization(raw, source) {
  let data;
  try { data=JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')); }
  catch { return {error:'结果不是有效 JSON，无法应用。',annotations:[],cuts:[]}; }
  if (!data || !Array.isArray(data.annotations) || !Array.isArray(data.cuts)) return {error:'缺少边注或切点列表。',annotations:[],cuts:[]};
  const annotations=data.annotations.slice(0,300).map(n=>{
    const quote=typeof n?.quote==='string'?n.quote:'';
    const at=uniqueOffset(source.text,quote);
    const valid=TYPES.includes(n?.type) && typeof n?.text==='string' && n.text.trim() && at>=0;
    const start=at<0?null:source.start+at,end=at<0?null:start+quote.length;
    const anchor=at<0?null:{start,end,revision:source.revision,quote,before:source.text.slice(Math.max(0,at-24),at),after:source.text.slice(at+quote.length,at+quote.length+24),status:'located'};
    return {id:uid(),type:TYPES.includes(n?.type)?n.type:'写法',quote,text:typeof n?.text==='string'?n.text:'',start,end,anchor,revision:source.revision,valid:!!valid,hidden:false, status:valid?'待确认':'待定位'};
  });
  const cuts=data.cuts.slice(0,100).map(c=>{
    const quote=typeof c?.quote==='string'?c.quote:'';
    const at=uniqueOffset(source.text,quote);
    const offset=at<0?null:source.start+at+quote.length;
    const valid=offset!==null && at+quote.length<source.text.length && typeof c?.reason==='string';
    return {id:uid(),quote,offset,reason:typeof c?.reason==='string'?c.reason:'',title:typeof c?.title==='string'?c.title:'',valid};
  });
  return {annotations,cuts};
}
export function mergeAnnotations(existing, incoming) {
  const result=[...existing];
  for (const n of incoming) {
    // Preserve corrections and dismissals for the same evidence and category.
    if (!result.some(x=>x.quote===n.quote && x.type===n.type)) result.push(n);
  }
  return result;
}
export function selectExperiences(experiences, skip=[]) {
  return (experiences??[]).filter(e=>e.enabled && !skip.includes(e.id));
}
export function experienceText(e) {
  return [e.text, e.context && '适用情境：'+e.context, e.exception && '例外：'+e.exception].filter(Boolean).join('\n');
}
export function saveExperiences(existing, candidates) {
  const result=[...existing];
  for(const c of candidates) {
    if(!c.selected || !c.text?.trim() || result.some(e=>e.id===c.id)) continue;
    result.push({id:c.id,text:c.text.trim(),context:c.context?.trim()??'',exception:c.exception?.trim()??'',evidence:c.evidence??null,origin:c.origin??'作者自写',enabled:false,createdAt:new Date().toISOString()});
  }
  return result;
}
