import {Driver} from '@ydbjs/core';
import {CredentialsProvider} from '@ydbjs/auth';
import {query} from '@ydbjs/query';
let pending, currentToken;
class FunctionCredentials extends CredentialsProvider { async getToken(){ return currentToken; } }
function diagnostic(error,stage) {
  const hint=String(error?.message||'').slice(0,2000);
  const c=String(error?.code||error?.status||'');
  const label=/access denied|unauthorized|permission|forbidden|does not have access/i.test(hint)||['7','16','400010','400020'].includes(c)?'permission':
    /deadline|time.?out|aborted/i.test(hint)?'timeout':
    /syntax|parse|type mismatch|unknown column|resolve|cannot find table/i.test(hint)?'query':
    /network|unavailable|connection|ENOTFOUND/i.test(hint)?'network':'other';
  return Error('db_'+stage+'_'+label);
}
export async function connect(endpoint,token) {
  if(typeof token!=='string'||!token)throw Error('missing_identity');
  currentToken=token;
  if (!/^grpcs:\/\/ydb\.serverless\.yandexcloud\.net:2135\/ru-central1\/[a-z0-9]+\/[a-z0-9]+$/.test(endpoint||'')) throw Error('missing_database');
  if (!pending) pending = (async()=>{
    const driver=new Driver(endpoint,{credentialsProvider:new FunctionCredentials()});
    try { await driver.ready(AbortSignal.timeout(4500)); } catch(error) { void driver.close(); throw diagnostic(error,'connect'); }
    return makeDb(query(driver));
  })().catch(error=>{pending=undefined; throw error;});
  return pending;
}
export function makeDb(sql) {
  return {
    add({id,scope,lead,at}){
      const day=new Date(Math.floor(at/86400000)*86400000), stamp=new Date(at), minute=new Date(at-60000);
      return sql.begin(async tx=>{
        const [[counts]]=await tx`SELECT COUNT(*) AS daily, COUNT_IF(scope = ${scope}) AS client, COUNT_IF(scope = ${scope} AND stamped >= CAST(${minute} AS Timestamp)) AS recent
          FROM leads WHERE stamped >= CAST(${day} AS Timestamp)`;
        if(BigInt(counts.daily)>=20n||BigInt(counts.client)>=8n||BigInt(counts.recent)>=3n)return false;
        await tx`INSERT INTO leads (id, stamped, scope, car, visit_slot, purpose, hint, flagged, state)
          VALUES (${id},CAST(${stamp} AS Timestamp),${scope},${lead.car},${lead.window},${lead.purpose},${lead.hint},${lead.injection},'queued'u)`;
        return true;
      });
    },
    claim(id) {
      return sql.begin(async tx=>{
        const [[lead]]=await tx`SELECT car, visit_slot AS window, purpose, hint FROM leads WHERE id=${id} AND state='queued'u`;
        if(!lead)return null;
        await tx`UPDATE leads SET state='processing'u WHERE id=${id}`;
        return lead;
      });
    },
    async finish(id, value, old='processing'){
      if(!value) {
        await sql`UPDATE leads SET state='failed'u WHERE id=${id} AND state=${old}`.timeout(4500);
        return;
      }
      await sql`UPDATE leads SET state='completed'u, category=${value.category}, summary=${value.summary}, next_step=${value.nextStep}, provider='yandex'u WHERE id=${id} AND state=${old}`.timeout(4500);
    },
    async feed() {
      const [rows]=await (async()=>{
        try{return await sql`SELECT id, stamped, car, visit_slot, purpose, state, category, summary, next_step, flagged, provider FROM leads ORDER BY stamped DESC LIMIT 20`.timeout(4500);}
        catch(error){throw diagnostic(error,'feed');}
      })();
      return rows.map(({id,stamped,car,visit_slot,purpose,state,category,summary,next_step,flagged,provider})=>({
        id,createdAt:new Date(stamped).toISOString(),car,window:visit_slot,purpose,status:state,category,
        summary:state==='failed'?'Агент не завершил обработку.':summary,nextStep:next_step,injection:Boolean(flagged),provider
      }));
    }
  };
}
