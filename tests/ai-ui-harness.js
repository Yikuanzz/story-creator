
const nativeFetch=window.fetch.bind(window);
const profiles=[{id:'local',name:'本机模拟',baseUrl:'http://127.0.0.1:18743/local/v1',model:'fixture-local',kind:'local',hasKey:false},{id:'remote',name:'远程型模拟',baseUrl:'http://127.0.0.1:18743/remote/v1',model:'fixture-remote',kind:'remote',hasKey:false}];
const settings={profiles,default:'local',overrides:{dialogue:'remote'}};
const captured=[];
let cancellationTestCount=0;
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
window.fetch=async (url,opts={})=>{
 if(typeof url!=='string'||!url.startsWith('/api/ai/'))return nativeFetch(url,opts);
 const path=url.slice('/api/ai/'.length),body=opts.body?JSON.parse(opts.body):{};
 if(path==='settings')return json(settings);
 if(path==='test')return json({status:'连接成功',model:profiles.find(p=>p.id===body.profileId)?.model});
 if(path!=='complete')return json({error:'测试未实现'},400);
 captured.push(body);document.querySelector('#received').textContent=JSON.stringify(captured,null,2);
 const input=body.messages[0].content;let text='她把信压在杯子下面，转身去关火。';
 if(input.startsWith('【整理要求】')){
  const raw=input.split('【原文】\n')[1]||'',quote=raw.match(/^[^。！？\n]+[。！？]?/)?.[0]||'';
  text=JSON.stringify({annotations:[{type:'情节',quote,text:'动作候选'}],cuts:raw.length>quote.length?[{quote,title:'后续',reason:'动作完成后转换'}]:[]});
 } else if(input.startsWith('【对稿要求】')){
  text=JSON.stringify({change:'动作替换了直接描述。',tradeoff:'日常感增强，异常感减弱。',hypothesis:'可能想延迟揭晓。',question:'角色看见线索了吗？',suggestions:[{text:'少写手抖'},{text:'先核对角色是否看见线索'}]});
 }
 if(!body.stream)return json({text});
 const data=[...text].map(t=>'data: '+JSON.stringify({type:'delta',text:t})+'\n\n').join('')+'data: {"type":"done","text":""}\n\n';
 if(input.includes('隔离取消测试')&&++cancellationTestCount===1){
   setTimeout(()=>document.querySelector('[data-ai^="stop:"]')?.click(),700);
   const enc=new TextEncoder(),lines=data.match(/data: .*?\n\n/g)||[];let i=0;
   return new Response(new ReadableStream({async pull(controller){if(i===lines.length){controller.close();return}await new Promise(r=>setTimeout(r,180));if(!opts.signal?.aborted)controller.enqueue(enc.encode(lines[i++]));else controller.error(new DOMException('Stopped','AbortError'))}}),{headers:{'Content-Type':'text/event-stream'}});
 }
 if(input.includes('隔离慢速测试')){
   const enc=new TextEncoder(),lines=data.match(/data: .*?\n\n/g)||[];let i=0;
   return new Response(new ReadableStream({async pull(controller){if(i===lines.length){controller.close();return}await new Promise(r=>setTimeout(r,180));if(!opts.signal?.aborted)controller.enqueue(enc.encode(lines[i++]));else controller.error(new DOMException('Stopped','AbortError'))}}),{headers:{'Content-Type':'text/event-stream'}});
 }
 return new Response(data,{headers:{'Content-Type':'text/event-stream'}});
};
await import('./app.js');

