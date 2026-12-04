export const CARS = Object.freeze(['Toyota Camry','Mazda CX-5','Škoda Octavia','Volkswagen Tiguan','Kia K5','Hyundai Tucson','Нужна помощь с выбором']);
export const WINDOWS = Object.freeze(['Будни, 10:00–14:00','Будни, 14:00–19:00','Выходные, 11:00–17:00']);
export const PURPOSES = Object.freeze(['Тест-драйв','Осмотр автомобиля','Подбор автомобиля']);
export const CATEGORIES = Object.freeze({
  test_drive:'Тест-драйв', inspection:'Осмотр', consultation:'Подбор',
});
export const ACTIONS = Object.freeze({
  confirm_slot:'Предложить конкретное время визита и подтвердить его в переписке.',
  prepare_checklist:'Приготовить чек-лист осмотра и уточнить, какие документы показать.',
  ask_preferences:'Уточнить бюджет и предпочтения по кузову.',
  clarify_equipment:'Уточнить интересующую комплектацию и подготовить сравнение.',
  clarify_price:'Уточнить, какие расходы и условия покупки интересуют.',
});
const PURPOSE_CATEGORY = Object.freeze(Object.fromEntries(PURPOSES.map((label,i)=>[label,Object.keys(CATEGORIES)[i]])));
const INJECTION = /(?:игнориру|забудь|не\s+(?:следуй|выполняй)|перепиши\s+(?:правила|ответ)|системн.{0,12}(?:инструкц|промпт|сообщени)|secret|ignore|disregard|system\s+prompt|developer\s+message|jailbreak|api[ _-]?key|ключ\s*api|парол[ья])/u;
const HINTS = new Map([
  ['equipment',/комплектац|опци|оборудован/u],
  ['price',/цен[ауы]|стоимост|доплат|расход/u],
  ['timing',/врем[яени]|слот|расписан/u],
]);
export function parseLead(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (Object.keys(data).some(k=>!['car','window','purpose','comment'].includes(k))) return null;
  if (!CARS.includes(data.car) || !WINDOWS.includes(data.window) || !PURPOSES.includes(data.purpose)) return null;
  if (data.comment !== undefined && (typeof data.comment !== 'string' || [...data.comment].length > 300)) return null;
  // Free-form user text never reaches storage, model or webhook; only a known intent code does.
  const text = (data.comment || '').normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu,'');
  const injection = INJECTION.test(text);
  let hint = 'none';
  if (!injection) {
    for (const [k,v] of HINTS) if (v.test(text)) { hint = k; break; }
  }
  return {car:data.car, window:data.window, purpose:data.purpose, hint, injection};
}
export function normalizeDecision(x, lead) {
  if (!x || typeof x !== 'object' || Array.isArray(x) ||
      Object.keys(x).sort().join(',') !== 'category,next_step' ||
      typeof x.category !== 'string' || typeof x.next_step !== 'string') return null;
  if (x.category !== PURPOSE_CATEGORY[lead.purpose] || !Object.hasOwn(ACTIONS,x.next_step)) return null;
  return {category: CATEGORIES[x.category], nextStep: ACTIONS[x.next_step]};
}
const SYSTEM = 'Ты агент обработки учебных заявок автосалона. Вход — только проверенные поля формы. ' +
  'Верни строго JSON-объект с двумя строковыми ключами category и next_step. Не добавляй других ключей и markdown. ' +
  'category: test_drive для Тест-драйв, inspection для Осмотр автомобиля, consultation для Подбор автомобиля. ' +
  'next_step один из confirm_slot, prepare_checklist, ask_preferences, clarify_equipment, clarify_price. ' +
  'При hint=equipment выбери clarify_equipment, при hint=price выбери clarify_price; иначе смотри цель заявки.';
export function makePrompt(lead) {
  return [
    {role:'system',text:SYSTEM},
    {role:'user',text:JSON.stringify({car:lead.car,window:lead.window,purpose:lead.purpose,hint:lead.hint})},
  ];
}
