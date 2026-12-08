(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const initial = JSON.parse($('#seed-data').textContent).cards;
  const DB_NAME = 'recall-flashcards-local-v1';
  const STORE = 'content';
  let db = null;
  let cards = [];
  let mode = 'forward';
  let category = 'all';
  let randomize = false;
  let queue = [];
  let sessionTotal = 0;
  let known = 0;
  let knownIds = [];
  const SESSION_KEY = "recall-training-session-v1";
  let flipped = false;
  let deferredInstall = null;
  let toastTimer = 0;
  let inProgress = false;

  function toast(message) {
    const el = $('#toast');
    el.textContent = message;
    el.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('visible'), 3200);
  }
  function readSeed() { return initial.map((c) => ({...c, tags: [...(c.tags || [])]})); }
  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('IndexedDB недоступна'));
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Не удалось открыть хранилище'));
    });
  }
  function storeGet() {
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get('cards');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  function storeSet(value) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, 'cards');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Ошибка сохранения'));
    });
  }
  async function loadCards() {
    try {
      db = await openDatabase();
      const saved = await storeGet();
      if (Array.isArray(saved)) return saved;
      const seed = readSeed();
      await storeSet(seed);
      return seed;
    } catch (error) {
      console.warn('IndexedDB unavailable, falling back to localStorage', error);
      try {
        const saved = localStorage.getItem('recall-cards-v1');
        if (saved) return JSON.parse(saved);
      } catch (ignored) { console.warn('Local storage not available'); }
      return readSeed();
    }
  }
  async function saveCards() {
    try {
      if (db) await storeSet(cards);
      else localStorage.setItem('recall-cards-v1', JSON.stringify(cards));
      return true;
    } catch (err) {
      console.error(err);
      toast('Не удалось сохранить данные. Экспортируй JSON для резервной копии.');
      return false;
    }
  }
  function updateCategories() {
    const select = $('#category-select');
    const old = category;
    select.replaceChildren();
    const addOption = (value, text) => {
      const o = document.createElement('option'); o.value = value; o.textContent = text; select.appendChild(o);
    };
    addOption('all', `Все темы (${cards.length})`);
    [...new Set(cards.map(c => c.category || 'Разное'))].sort((a,b) => a.localeCompare(b, 'ru')).forEach(c => {
      addOption(c, `${c} (${cards.filter(x => x.category === c).length})`);
    });
    category = old !== 'all' && cards.some(c => c.category === old) ? old : 'all';
    select.value = category;
    $('#total-counter').querySelector('strong').textContent = cards.length;
  }
  function getActiveCards() { return cards.filter(c => category === 'all' || c.category === category); }
  function shuffle(arr) {
    for (let i=arr.length - 1; i>0; i--) {
      const j = Math.floor(Math.random() * (i+1));
      [arr[i],arr[j]] = [arr[j],arr[i]];
    }
    return arr;
  }
  // Persist the training cursor immediately: Android may discard the PWA process at any moment.
  function saveSession() {
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        version: 1, mode, category, randomize, queue: [...queue],
        knownIds: [...knownIds], flipped, savedAt: Date.now()
      }));
    } catch (error) {
      console.warn('Не удалось сохранить позицию тренировки', error);
      if (!sessionSaveWarned) { sessionSaveWarned = true; toast('Прогресс не сохраняется: проверь настройки памяти браузера'); }
    }
  }
  let sessionSaveWarned = false;
  // Reconcile saved progress with the current collection, including newly imported cards.
  function reconcileSession() {
    const active = getActiveCards().map(c => c.id);
    const allow = new Set(active);
    knownIds = [...new Set(knownIds)].filter(id => allow.has(id));
    const done = new Set(knownIds);
    queue = [...new Set(queue)].filter(id => allow.has(id) && !done.has(id));
    const present = new Set([...knownIds, ...queue]);
    const added = active.filter(id => !present.has(id));
    if (randomize) shuffle(added);
    queue.push(...added);
    sessionTotal = knownIds.length + queue.length;
    known = knownIds.length;
    if (!queue.length) flipped = false;
    render();
  }
  function restoreSession() {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); }
    catch (_) { return false; }
    if (!saved || saved.version !== 1 || !Array.isArray(saved.queue) || !Array.isArray(saved.knownIds)) return false;
    mode = ['forward','reverse'].includes(saved.mode) ? saved.mode : 'forward';
    category = (saved.category === 'all' || cards.some(c => c.category === saved.category)) ? saved.category : 'all';
    randomize = Boolean(saved.randomize);
    queue = saved.queue.filter(x => typeof x === 'string');
    knownIds = saved.knownIds.filter(x => typeof x === 'string');
    flipped = Boolean(saved.flipped);
    $('#category-select').value = category;
    $$('.mode-button').forEach(button => {
      const active = button.dataset.mode === mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed',String(active));
    });
    $('#shuffle-btn').setAttribute('aria-pressed', String(randomize));
    $('#shuffle-btn').title = randomize ? 'Выключить случайный порядок' : 'Включить случайный порядок';
    reconcileSession();
    return true;
  }
  function resetSession(focusId = null) {
    const relevant = getActiveCards();
    queue = relevant.map(c => c.id);
    if (randomize) shuffle(queue);
    if (focusId && queue.includes(focusId)) queue = [focusId, ...queue.filter(i => i !== focusId)];
    sessionTotal = queue.length;
    known = 0;
    knownIds = [];
    flipped = false;
    clearTimeout(flipSettleTimer);
    $('#flashcard').classList.remove('flipped', 'scroll-ready');
    render();
  }
  function currentCard() { return cards.find(c => c.id === queue[0]); }
  function render() {
    const done = queue.length === 0;
    $('#done-zone').hidden = !done;
    $('#card-zone').hidden = done;
    $('#card-actions').hidden = done;
    const pct = sessionTotal ? Math.round((known / sessionTotal) * 100) : 0;
    $('#progress-fill').style.width = `${pct}%`;
    $('#progress-track').setAttribute('aria-valuenow', String(pct));
    $('#progress-label').textContent = done ? (sessionTotal ? 'Все карточки пройдены' : 'Нет карточек') : `Осталось: ${queue.length} из ${sessionTotal}`;
    $('#learned-label').textContent = `Выучено: ${known}`;
    if (done) {
      $('.done-title').textContent = sessionTotal ? 'Сессия пройдена!' : 'Карточек пока нет';
      $('.done-card p').textContent = sessionTotal ? 'Все карточки этого набора отмечены как изученные. Повторение — ключ к памяти.' : 'Импортируй JSON с карточками в настройках.';
      $('#study-tip').textContent = sessionTotal ? 'Можешь пройти набор ещё раз в обратном направлении.' : 'Для начала загрузи карточки через настройки.';
      saveSession();
      return;
    }
    const card = currentCard();
    if (!card) return;
    const prompt = mode === 'forward' ? card.front : card.back;
    const answer = mode === 'forward' ? card.back : card.front;
    $('#card-category').textContent = String(card.category || 'Карточка').toUpperCase();
    $('#prompt-label').textContent = mode === 'forward' ? 'ВСПОМНИ ЗНАЧЕНИЕ' : 'ВСПОМНИ ТЕРМИН / КОМАНДУ';
    $('#answer-label').textContent = mode === 'forward' ? 'ЧТО ЭТО ЗНАЧИТ' : 'ПРАВИЛЬНАЯ КОМАНДА / ТЕРМИН';
    $('#card-prompt').textContent = prompt;
    $('#card-answer').textContent = answer;
    $('#card-details').textContent = card.details || '';
    $('#card-details').hidden = !card.details;
    const hasExample = !!card.example;
    $('#card-example').hidden = !hasExample;
    $('#example-text').textContent = card.example || '';
    const hasImage = typeof card.image === 'string' && /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(card.image);
    $('#card-image').hidden = !hasImage;
    $('#card-image').src = hasImage ? card.image : '';
    $('#study-tip').textContent = mode === 'forward' ? 'Сначала вспомни назначение команды, потом открывай ответ.' : 'Прочитай описание и попробуй назвать команду.';
    updateFlip(flipped, true);
  }
  let flipSettleTimer = null;
  function updateFlip(value, immediate = false) {
    if (!queue.length) return;
    clearTimeout(flipSettleTimer);
    const el = $('#flashcard');
    // Scrolling inside a rotated 3D parent fails in mobile Chromium.
    // Flatten the revealed side once the flip animation has completed.
    if (el.classList.contains('scroll-ready')) {
      el.classList.remove('scroll-ready');
      void el.offsetWidth; // establish the rotated start position for the return flip
    }
    flipped = value;
    if (immediate) el.style.transition = 'none';
    el.classList.toggle('flipped', flipped);
    el.setAttribute('aria-pressed', String(flipped));
    $('.card-front').setAttribute('aria-hidden', String(flipped));
    $('.card-back').setAttribute('aria-hidden', String(!flipped));
    $('#reveal-btn').hidden = flipped;
    $('#grade-actions').hidden = !flipped;
    if (flipped) {
      $('#flashcard .card-answer-content').scrollTop = 0;
      if (immediate) el.classList.add('scroll-ready');
      else flipSettleTimer = setTimeout(() => {
        if (flipped) el.classList.add('scroll-ready');
      }, 580);
    }
    saveSession();
    if (immediate) requestAnimationFrame(() => { requestAnimationFrame(() => { el.style.transition = ''; }); });
  }
  function grade(type) {
    if (!flipped || !queue.length) return;
    const id = queue.shift();
    if (type === 'know') {
      if (!knownIds.includes(id)) knownIds.push(id);
      known = knownIds.length;
    } else queue.push(id);
    flipped = false;
    saveSession();
    render();
    if (!queue.length) toast('Сессия завершена!');
  }
  function simpleHash(s) {
    let h = 2166136261;
    for (const ch of s) {h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619);}
    return (h>>>0).toString(36);
  }
  function parseImport(json) {
    const raw = Array.isArray(json) ? json : (json && json.cards);
    if (!Array.isArray(raw) || !raw.length) throw new Error('Ожидался JSON с непустым массивом cards');
    if (raw.length > 20000) throw new Error('Слишком много карточек (максимум 20000)');
    const ids = new Set();
    return raw.map((c, i) => {
      if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error(`Карточка ${i+1}: нужен объект`);
      if (typeof c.front !== 'string' || !c.front.trim() || typeof c.back !== 'string' || !c.back.trim()) throw new Error(`Карточка ${i+1}: нужны непустые front и back`);
      if (c.front.length > 3000 || c.back.length > 6000) throw new Error(`Карточка ${i+1}: слишком длинный текст`);
      const cat = String(c.category || 'Разное').trim().slice(0, 60) || 'Разное';
      const id = String(c.id || `${cat.toLowerCase().replace(/\W+/g,'-')}-${simpleHash(c.front.toLowerCase())}`).trim();
      if (ids.has(id)) throw new Error(`Дублируется ID ${id} внутри файла`);
      ids.add(id);
      let image = null;
      if (c.image !== undefined && c.image !== null && c.image !== '') {
        if (typeof c.image !== 'string' || !/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(c.image)) throw new Error(`Карточка ${i+1}: image должен быть data:image с base64 (PNG/JPEG/WebP/GIF)`);
        image = c.image;
      }
      return {
        id, category:cat, front:c.front.trim(), back:c.back.trim(),
        details:String(c.details || '').slice(0, 12000), example:String(c.example || '').slice(0, 6000),
        tags:Array.isArray(c.tags) ? c.tags.filter(t => typeof t === 'string').slice(0, 20) : [],
        ...(image ? {image} : {})
      };
    });
  }
  function openModal(id) {
    $(id).hidden = false;
    document.body.style.overflow = 'hidden';
    if (id === '#library-overlay') { $('#library-search').value = ''; renderLibrary(); $('#library-search').focus(); }
  }
  function closeModal(id) {
    $(id).hidden = true;
    if ($('#modal-overlay').hidden && $('#library-overlay').hidden) document.body.style.overflow = '';
  }
  function renderLibrary() {
    const q = $('#library-search').value.trim().toLowerCase();
    const filtered = cards.filter(c => [c.front,c.back,c.details,c.category,...(c.tags||[])].some(v => String(v||'').toLowerCase().includes(q)));
    $('#library-count').textContent = `Найдено: ${filtered.length} из ${cards.length}`;
    const el = $('#library-list');
    el.replaceChildren();
    const frag = document.createDocumentFragment();
    for (const c of filtered.slice(0, 250)) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'library-entry';
      const l = document.createElement('div');
      const title = document.createElement('strong'); title.textContent = c.front;
      const sub = document.createElement('span'); sub.textContent = `${c.category} · ${c.back.slice(0, 75)}`;
      l.append(title,sub);
      const a = document.createElement('span'); a.className = 'entry-action'; a.textContent = 'Учить ↗';
      b.append(l,a);
      b.addEventListener('click', () => {
        category = 'all'; $('#category-select').value = category;
        resetSession(c.id);
        closeModal('#library-overlay');
        window.scrollTo({top:0,behavior:'smooth'});
      });
      frag.append(b);
    }
    el.append(frag);
    if (filtered.length > 250) {
      const tip = document.createElement('p'); tip.textContent = 'Показаны первые 250 результатов. Уточни поиск.'; tip.className='library-count';el.append(tip);
    }
  }
  function downloadJSON() {
    const data = JSON.stringify({version:1,cards},null,2);
    const url = URL.createObjectURL(new Blob([data],{type:'application/json;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `recall-cards-${new Date().toISOString().slice(0,10)}.json`;
    document.body.append(link);link.click();link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast('Резервная копия скачана');
  }
  async function importFile(file) {
    if (!file) return;
    try {
      if (file.size > 12 * 1024 * 1024) throw new Error('Файл больше 12 МБ — слишком большой для этого импорта');
      const obj = JSON.parse(await file.text());
      const imported = parseImport(obj);
      const importMode = $('input[name="import-mode"]:checked').value;
      if (importMode === 'replace' && !window.confirm(`Заменить все ${cards.length} текущих карточек на ${imported.length} из файла?\n\nРекомендуем сначала скачать резервную копию.`)) return;
      const previous = cards;
      const before = new Map(previous.map(c => [c.id,c]));
      if (importMode === 'replace') cards = imported;
      else {
        const merged = new Map(previous.map(c => [c.id,c]));
        imported.forEach(c => merged.set(c.id,c));
        cards = [...merged.values()];
      }
      const inserted = imported.filter(c => !before.has(c.id)).length;
      const updated = imported.length - inserted;
      const ok = await saveCards();
      updateCategories();reconcileSession();
      $('#import-result').textContent = ok ? (importMode === 'replace' ? `Заменено: ${cards.length} карточек.` : `Готово: добавлено ${inserted}, обновлено ${updated}. Всего ${cards.length}.`) : 'Импортированное содержимое сейчас видно, но сохранить его не удалось.';
      toast(importMode === 'replace' ? 'Коллекция заменена' : 'Коллекция обновлена');
    } catch (error) {
      console.error(error);
      $('#import-result').textContent = `Ошибка: ${error.message}`;
      toast('Проверь формат JSON');
    } finally {$('#import-file').value='';}
  }
  async function restoreSeed() {
    if (!confirm(`Удалить все изменения и вернуть ${initial.length} стартовых карточек? Сначала можно сохранить резервную копию.`)) return;
    cards = readSeed();await saveCards();category='all';updateCategories();resetSession();
    $('#import-result').textContent='Стартовый набор восстановлен.';
    toast('Стартовые карточки восстановлены');
  }
  function updateConnection() {
    if (location.protocol === 'file:') $('#offline-state').textContent = '● Локальный файл';
    else $('#offline-state').textContent = navigator.onLine ? '● Доступно офлайн' : '● Офлайн режим';
  }
  const THEME_KEY = 'recall-theme-v1';
  function applyTheme(theme) {
    const dark = theme === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const toggle = $('#theme-toggle');
    toggle.setAttribute('aria-pressed', String(dark));
    toggle.setAttribute('aria-label', dark ? 'Включить светлую тему' : 'Включить тёмную тему');
    toggle.title = dark ? 'Включить светлую тему' : 'Включить тёмную тему';
    $('meta[name="theme-color"]').content = dark ? '#0b1525' : '#101a2d';
  }
  function readTheme() {
    try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; }
    catch (_) { return 'light'; }
  }
  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try { localStorage.setItem(THEME_KEY, next); }
    catch (_) { toast('Тема изменена, но не удалось сохранить выбор'); }
  }
  function events() {
    $$('.mode-button').forEach(button => button.addEventListener('click', () => {
      mode = button.dataset.mode;
      $$('.mode-button').forEach(b => {b.classList.toggle('active',b===button);b.setAttribute('aria-pressed',String(b===button));});
      resetSession();
    }));
    $('#category-select').addEventListener('change', e => {category = e.target.value;resetSession();});
    $('#shuffle-btn').addEventListener('click', e => {
      randomize = !randomize;
      e.currentTarget.setAttribute('aria-pressed',String(randomize));
      e.currentTarget.title = randomize ? 'Выключить случайный порядок' : 'Включить случайный порядок';
      resetSession();
    });
    // Distinguish a tap (flip) from a vertical swipe (scroll the answer).
    const flashcard = $('#flashcard');
    let touchOrigin = null;
    let suppressTapUntil = 0;
    flashcard.addEventListener('touchstart', e => {
      if (e.touches.length === 1) touchOrigin = {x:e.touches[0].clientX, y:e.touches[0].clientY};
    }, {passive:true});
    flashcard.addEventListener('touchmove', e => {
      if (!touchOrigin || !e.touches.length) return;
      if (Math.abs(e.touches[0].clientY - touchOrigin.y) > 8 ||
          Math.abs(e.touches[0].clientX - touchOrigin.x) > 8) {
        suppressTapUntil = performance.now() + 700;
      }
    }, {passive:true});
    flashcard.addEventListener('touchend', () => { touchOrigin = null; }, {passive:true});
    flashcard.addEventListener('touchcancel', () => { touchOrigin = null; }, {passive:true});
    flashcard.addEventListener('click', () => {
      if (performance.now() < suppressTapUntil) return;
      updateFlip(!flipped);
    });
    flashcard.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.repeat) {e.preventDefault();updateFlip(!flipped);}
    });
    $('#reveal-btn').addEventListener('click', () => updateFlip(true));
    $('#again-btn').addEventListener('click', () => grade('again'));
    $('#know-btn').addEventListener('click', () => grade('know'));
    $('#reset-session').addEventListener('click', () => resetSession());
    $('#done-restart').addEventListener('click', () => resetSession());
    $('#theme-toggle').addEventListener('click', toggleTheme);
    $('#settings-open').addEventListener('click', () => openModal('#modal-overlay'));
    $('#modal-close').addEventListener('click', () => closeModal('#modal-overlay'));
    $('#library-open').addEventListener('click', () => openModal('#library-overlay'));
    $('#library-close').addEventListener('click', () => closeModal('#library-overlay'));
    $$('.modal-overlay').forEach(v => v.addEventListener('click', e => {if (e.target === v) closeModal('#'+v.id); }));
    $('#import-btn').addEventListener('click', () => $('#import-file').click());
    $('#import-file').addEventListener('change', e => importFile(e.target.files[0]));
    $('#export-btn').addEventListener('click', downloadJSON);
    $('#restore-btn').addEventListener('click', restoreSeed);
    $('#library-search').addEventListener('input', renderLibrary);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {closeModal('#modal-overlay');closeModal('#library-overlay');return;}
      if (!$('#modal-overlay').hidden || !$('#library-overlay').hidden) return;
      if (e.target.matches('input, textarea, select')) return;
      if (e.code === 'Space' && !e.repeat && queue.length) {e.preventDefault();updateFlip(!flipped);}
      if (e.code === 'ArrowRight' && !e.repeat && flipped) {e.preventDefault();grade('know');}
    });
    window.addEventListener('online',updateConnection);
    window.addEventListener('offline',updateConnection);
    window.addEventListener('beforeinstallprompt', e => {e.preventDefault();deferredInstall=e;$('#install-btn').hidden=false;});
    $('#install-btn').addEventListener('click', async () => {
      if (!deferredInstall) return toast('Используй пункт «Установить приложение» в меню браузера');
      deferredInstall.prompt();
      await deferredInstall.userChoice;
      deferredInstall=null;$('#install-btn').hidden=true;
    });
  }
  async function main() {
    applyTheme(readTheme());
    cards = await loadCards();
    events();updateConnection();updateCategories();
    if (restoreSession()) toast('Продолжаем с места остановки — прогресс сохранён');
    else resetSession();
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname))) {
      navigator.serviceWorker.register('./sw.js').catch(e => console.warn('Service worker:',e));
    }
  }
  main().catch(e => {console.error(e);toast('Не удалось загрузить приложение');});
})();
