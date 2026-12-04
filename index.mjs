import {readFileSync} from 'node:fs';
import {parseLead,makePrompt,normalizeDecision} from './agent.mjs';
import {hasSecret,keyedHash,makeSignedHeaders,verifyEnvelope} from './signing.mjs';
const types={page:['index.html','text/html'],css:['styles.css','text/css'],js:['main.js','application/javascript']};
const assets=Object.fromEntries(Object.entries(types).map(([key,[file,type]])=>[key,{body:readFileSync(new URL('./public/'+file,import.meta.url),'utf8'),type}]));
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const reply=(statusCode,msg,type='application/json',cache='no-store')=>({statusCode,headers:{
  'Content-Type':type+'; charset=utf-8','Cache-Control':cache,'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
},body:type==='application/json'?JSON.stringify(msg):msg});
const err=(code,error)=>reply(code,{error});
const normalizeHeaders=(h)=>Object.fromEntries(Object.entries(h||{}).map(([k,v])=>[k.toLowerCase(),v]));
const bodyOf=evt=>{
  if(typeof evt.body!=='string'||evt.body.length>4000)throw Error('invalid_body');
  const bytes=Buffer.from(evt.body,evt.isBase64Encoded?'base64':'utf8');
  if(bytes.length>2048)throw Error('invalid_body');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
};
const endpointOK=str=>/^https:\/\/functions\.yandexcloud\.net\/[a-z0-9]{16,40}$/.test(str||'');
const completion='https://llm.api.cloud.yandex.net/foundationModels/v1/completion';
export async function model(lead,token,folder,http=fetch){
  if(!token||!/^[a-z0-9]{10,40}$/.test(folder||''))throw Error('model_config');
  const messages=makePrompt(lead);
  messages[0].text=messages[0].text.replace('с двумя строковыми ключами category и next_step','с тремя строковыми ключами category, next_step и note')+
    ' В note напиши одно короткое конкретное наблюдение по-русски до 145 символов. Не добавляй ссылок, контактов и обещаний.';
  const res=await http(completion,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','x-folder-id':folder},
    body:JSON.stringify({modelUri:'gpt://'+folder+'/yandexgpt-lite/latest',completionOptions:{stream:false,temperature:0,maxTokens:170},messages}),
    redirect:'error',signal:AbortSignal.timeout(11500)});
  if(!res.ok)throw Error('model_http');
  const data=await res.json();
  const raw=data?.result?.alternatives?.[0]?.message?.text;
  if(typeof raw!=='string'||raw.length>620)throw Error('model_output');
  const clean=raw.trim().match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i)?.[1]??raw;
  const parsed=JSON.parse(clean);
  if(!parsed||Object.keys(parsed).sort().join(',')!=='category,next_step,note')throw Error('model_output');
  const decision=normalizeDecision({category:parsed.category,next_step:parsed.next_step},lead);
  if(!decision)throw Error('model_output');
  const note=typeof parsed.note==='string'?parsed.note.trim():'';
  const safe=/^[\p{L}\p{M}\p{N} ,.!?:;()«»\-–]{8,145}$/u.test(note)&&!/(?:https?|www|\.ru\b|\.com\b|(?:\d[ .-]*){7,})/i.test(note);
  return {...decision,summary:safe?note:null};
}
export function createHandler({env=process.env,getDb=async (endpoint,ctx)=>(await import('./database.mjs')).connect(endpoint,ctx?.token?.access_token),http=fetch,now=Date.now}={}){
  return async (evt,ctx)=>{
    try{
      const route=evt?.queryStringParameters?.r||'page';
      const method=evt?.httpMethod;
      if(Object.hasOwn(assets,route)) {
        const {body,type}=assets[route];
        return method==='GET'||method==='HEAD'?reply(200,method==='HEAD'?'':body,type,'public, max-age=300'):err(405,'Метод не поддерживается.');
      }
      if(route==='feed'){
        if(method!=='GET')return err(405,'Метод не поддерживается.');
        return reply(200,{items:await (await getDb(env.YDB_CONNECTION,ctx)).feed()});
      }
      if(!['submit','webhook'].includes(route))return err(404,'Маршрут не найден.');
      if(method!=='POST')return err(405,'Ожидается POST.');
      if(!hasSecret(env)||!endpointOK(env.FUNCTION_URL))return err(503,'Обработка временно недоступна.');
      const headers=normalizeHeaders(evt.headers);
      if(!/^application\/json(?:\s*;|$)/i.test(headers['content-type']||''))return err(415,'Ожидается JSON.');
      let raw;
      try{raw=bodyOf(evt);}catch{return err(413,'Тело запроса слишком большое или не UTF-8.');}
      if(route==='webhook'){
        if(!await verifyEnvelope(env.WEBHOOK_SECRET,headers,raw,now()))return err(401,'Подпись вебхука не прошла проверку.');
        let event;
        try{event=JSON.parse(raw);}catch{return err(400,'Некорректный JSON.');}
        if(event?.type!=='lead.created'||!UUID.test(event?.id||'')||Object.keys(event).sort().join(',')!=='id,type')return err(400,'Неизвестный формат.');
        const db=await getDb(env.YDB_CONNECTION,ctx), lead=await db.claim(event.id);
        if(!lead)return reply(200,{received:true,duplicate:true});
        try {
          const outcome=await model(lead,ctx?.token?.access_token,env.AI_FOLDER_ID,http);
          await db.finish(event.id,outcome);
          return reply(200,{received:true,completed:true});
        } catch {await db.finish(event.id,null); return err(502,'Агент не завершил обработку.');}
      }
      if(headers.origin&&headers.origin!==new URL(env.FUNCTION_URL).origin)return err(403,'Внешний источник запроса не разрешён.');
      let payload;
      try{payload=JSON.parse(raw);}catch{return err(400,'Некорректный JSON.');}
      const lead=parseLead(payload);
      if(!lead)return err(400,'Проверьте поля и длину комментария.');
      const at=now(), id=crypto.randomUUID();
      const scope=await keyedHash(env.WEBHOOK_SECRET,Math.floor(at/86400000)+':'+(evt.requestContext?.identity?.sourceIp||'unknown'));
      const db=await getDb(env.YDB_CONNECTION,ctx);
      if(!await db.add({id,scope,lead,at}))return err(429,'Лимит учебных заявок исчерпан.');
      const hook=JSON.stringify({type:'lead.created',id});
      try{
        const res=await http(env.FUNCTION_URL+'?r=webhook',{method:'POST',headers:await makeSignedHeaders(env.WEBHOOK_SECRET,hook,now()),body:hook,redirect:'error',signal:AbortSignal.timeout(21000)});
        if(res.ok)return reply(202,{id,status:'completed'});
        await db.finish(id,null,'queued');
        return reply(202,{id,status:'failed'});
      }catch{ return reply(202,{id,status:'queued'}); }
    } catch(error) {
      console.error('operation_failed',typeof error?.status==='number'?error.status:error?.name||'Error');
      const safe=/^(?:missing_(?:identity|database)|db_(?:connect|feed)_(?:permission|timeout|query|network|other))$/.test(error?.message||'')?error.message:error?.code==='ERR_MODULE_NOT_FOUND'?'db_module_missing':'server_error';
      return reply(503,{error:'Не удалось завершить запрос.',code:safe});
    }
  };
}
export const handler=createHandler();
