'use strict';

const form = document.getElementById('lead-form');
const submitResult = document.getElementById('submit-result');
const submitButton = form.querySelector('button[type="submit"]');
const submitLabel = document.getElementById('submit-label');
const comment = document.getElementById('comment');
const charCount = document.getElementById('char-count');
const connection = document.getElementById('connection');
const feedList = document.getElementById('feed-list');
const feedCount = document.getElementById('feed-count');
const feedMessage = document.getElementById('feed-message');
const tracked = document.getElementById('tracked');
const trackedId = document.getElementById('tracked-id');
const trackedStatus = document.getElementById('tracked-status');
const labels = Object.freeze({queued:'В очереди',processing:'Обрабатывается',completed:'Готово',failed:'Ошибка обработки',rejected:'Отклонена'});
const providers = Object.freeze({yandex:'Yandex AI Studio',rules:'Резервные правила'});
const clock = new Intl.DateTimeFormat('ru-RU', {hour:'2-digit', minute:'2-digit', day:'numeric', month:'short', timeZone:'Europe/Moscow'});
let latestId = '';
let previousItems = [];
let lastFeedJSON = '';
let haveFeed = false;
let loadingFeed = false;
let isSubmitting = false;

function el(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}
function statusLabel(status) {
  return typeof status === 'string' && Object.hasOwn(labels, status) ? labels[status] : 'Статус уточняется';
}
function providerLabel(provider) {
  return typeof provider === 'string' && Object.hasOwn(providers, provider) ? providers[provider] : '';
}
function setConnection(state, text) {
  connection.className = 'connection' + (state ? ' is-' + state : '');
  connection.querySelector('span').textContent = text;
}
function displayResult(text, error = false) {
  submitResult.hidden = false;
  submitResult.textContent = text;
  submitResult.classList.toggle('is-error', error);
}
function labelTime(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? clock.format(date) + ' МСК' : '';
}
function renderTrack() {
  if (!latestId) return;
  tracked.hidden = false;
  trackedId.textContent = latestId;
  const item = previousItems.find(e => e.id === latestId);
  const next = item ? statusLabel(item.status) : 'Принята сервером; ожидаю обновление ленты';
  if (trackedStatus.textContent !== next) trackedStatus.textContent = next;
}
function renderItem(item) {
  const row = el('li', 'feed-item');
  const top = el('div', 'feed-top');
  top.append(el('h3', '', item.car || 'Заявка'), el('span', 'state' + (Object.hasOwn(labels, item.status) ? ' state-' + item.status : ''), statusLabel(item.status)));
  row.append(top, el('p', 'feed-facts', [item.purpose, item.window].filter(Boolean).join(' · ')));
  if (item.category) {
    const category = el('p', 'feed-detail');
    category.append(el('b', '', 'Категория: '), document.createTextNode(item.category));
    row.append(category);
  }
  if (item.summary) row.append(el('p', 'feed-detail', item.summary));
  if (item.nextStep) {
    const detail = el('p', 'feed-detail');
    detail.append(el('b', '', 'Дальше: '), document.createTextNode(item.nextStep));
    row.append(detail);
  }
  if (item.injection === true) row.append(el('p', 'feed-warning', 'В комментарии обнаружены инструкции, не относящиеся к заявке.'));
  const metadata = el('div', 'feed-meta');
  const provider = providerLabel(item.provider);
  metadata.append(el('span', '', [item.id, labelTime(item.createdAt)].filter(Boolean).join(' · ')));
  if (provider) metadata.append(el('span', '', provider));
  row.append(metadata);
  return row;
}
async function request(path, init = {}) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 26000);
  try {
    const response = await fetch(path, {...init, cache:'no-store', signal:controller.signal});
    let data;
    try { data = await response.json(); } catch { data = null; }
    return {response, data};
  } finally { window.clearTimeout(timeout); }
}
async function loadFeed() {
  if (loadingFeed) return;
  loadingFeed = true;
  try {
    const {response, data} = await request('?r=feed');
    if (!response.ok || !Array.isArray(data?.items)) throw new Error('Bad feed response');
    haveFeed = true;
    setConnection('', 'Лента подключена');
    const items = data.items.filter(item => item && typeof item.id === 'string');
    const signature = JSON.stringify(items);
    if (signature !== lastFeedJSON) {
      previousItems = items;
      lastFeedJSON = signature;
      feedList.replaceChildren(...items.map(renderItem));
      feedList.hidden = items.length === 0;
      feedCount.textContent = String(items.length).padStart(2, '0');
    }
    feedMessage.textContent = 'Заявок пока нет. Отправьте форму, чтобы увидеть первую.';
    feedMessage.hidden = items.length !== 0;
    renderTrack();
  } catch {
    setConnection('offline', 'Связь прервана');
    feedMessage.hidden = false;
    feedMessage.textContent = haveFeed ? 'Лента не обновилась. Повторю автоматически.' : 'Лента пока недоступна. Повторю автоматически.';
  } finally { loadingFeed = false; }
}

comment.addEventListener('input', () => { charCount.textContent = comment.value.length + ' / 300'; });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (isSubmitting || !form.reportValidity()) return;
  const values = new FormData(form);
  const payload = {
    car: values.get('car'),
    window: values.get('window'),
    purpose: values.get('purpose'),
    comment: String(values.get('comment') || '').trim()
  };
  if (/(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?\d[\s().-]*){10,})/i.test(payload.comment)) {
    displayResult('Убери из комментария телефон или электронную почту и отправь форму снова.', true);
    comment.focus();
    return;
  }
  isSubmitting = true;
  submitButton.disabled = true;
  submitLabel.textContent = 'Отправляю…';
  displayResult('Отправляю заявку на сервер.');
  try {
    const {response, data} = await request('?r=submit', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)});
    if (response.status !== 202 || typeof data?.id !== 'string' || !['completed','failed','queued','processing'].includes(data.status)) {
      if (response.status === 429) displayResult('Слишком много заявок. Подождите немного, затем попробуйте ещё раз.', true);
      else if (response.status >= 400 && response.status < 500) displayResult('Сервер отклонил заявку. Проверьте поля и уберите из комментария личные данные.', true);
      else displayResult('Сервер не подтвердил приём заявки. Проверьте ленту перед повтором.', true);
      return;
    }
    latestId = data.id;
    displayResult('Заявка ' + latestId + ' принята. Ответ и статус смотри в ленте.');
    form.reset();
    charCount.textContent = '0 / 300';
    renderTrack();
    void loadFeed();
  } catch {
    displayResult('Нет подтверждения от сервера. Проверьте ленту перед повторной отправкой.', true);
  } finally {
    isSubmitting = false;
    submitButton.disabled = false;
    submitLabel.textContent = 'Отправить заявку';
  }
});

window.addEventListener('hashchange', () => { if (location.hash === '#stream') void loadFeed(); });
void loadFeed();
window.setInterval(() => { if (!document.hidden && location.hash === '#stream') void loadFeed(); }, 5000);
