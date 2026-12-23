/* IELTS Vocab — Flashcard + ôn tập lặp lại ngắt quãng (spaced repetition)
 *
 * Trạng thái một từ:
 *   new      — chưa học lần nào (chưa có trong state.progress)
 *   learning — "Chưa thuộc", có cấp 1 → 5. Mỗi lần nhớ đúng lên 1 cấp, sai giữ nguyên cấp.
 *              Nhớ đúng ở cấp 5 → "Đã thuộc".
 *   known    — "Đã thuộc": vẫn được ôn lại theo khoảng cách tăng dần
 *              (1 → 3 → 7 → 14 → 30 → 60 → 120 ngày). Quên → quay về "Chưa thuộc".
 */
(() => {
  'use strict';

  const STORE_KEY = 'ielts-vocab-v1';
  const INTERVALS = [0, 1, 3, 7, 14, 30, 60, 120]; // số ngày theo "box"
  const LEVELS = 5;          // số cấp của từ "Chưa thuộc"
  const FORGOT_LEVEL = 3;    // từ "Đã thuộc" bị quên quay về "Chưa thuộc" ở cấp này
  const LIST_PAGE = 200;
  const POS_OPTIONS = ['n', 'v', 'adj', 'adv', 'prep', 'phrasal v', 'n. phr', 'v. phr', 'idiom', 'collocation', 'other'];
  const CUSTOM_TOPIC = { id: 'custom', name: 'Từ của tôi', group: 0, skills: 'Tự thêm' };
  const GROUP_INFO = {
    1: { label: 'Ưu tiên cao', chip: 'Học trước', cls: 'g1' },
    2: { label: 'Ưu tiên vừa', chip: 'Học sau', cls: 'g2' },
    0: { label: 'Từ của bạn', chip: 'Của bạn', cls: 'g0' },
  };

  // ------------------------------------------------------------------ utils
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').trim();
  const toKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = () => toKey(new Date());
  const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return toKey(d); };
  const daysBetween = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 86400000);
  const shuffle = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  function dueLabel(k) {
    const diff = daysBetween(today(), k);
    if (diff <= 0) return 'cần ôn hôm nay';
    if (diff === 1) return 'ôn lại ngày mai';
    return `ôn lại sau ${diff} ngày`;
  }

  // ------------------------------------------------------------------ dữ liệu gốc
  const TOPICS = [];
  const TOPIC_BY_ID = { custom: CUSTOM_TOPIC };
  const BUILTIN = [];
  (function buildBuiltin() {
    // Định nghĩa tiếng Anh + câu ví dụ (js/vocab-extra-*.js). Khóa: "từ" hoặc "từ#từ-loại"
    const extra = new Map();
    for (const block of window.VOCAB_EXTRA || []) {
      for (const line of block.split('\n')) {
        if (!line.trim()) continue;
        const [k, definition, example] = line.split('|').map((s) => (s || '').trim());
        extra.set(k.toLowerCase(), { definition, example });
      }
    }
    const seen = new Set();
    for (const t of window.VOCAB_TOPICS || []) {
      const topic = { id: String(t.id), name: t.name, group: t.group, skills: t.skills };
      TOPICS.push(topic);
      TOPIC_BY_ID[topic.id] = topic;
      for (const line of t.words.split('\n')) {
        if (!line.trim()) continue;
        const [word, pos, ipa, meaning] = line.split('|').map((s) => (s || '').trim());
        if (!word || !meaning) continue;
        const key = word.toLowerCase() + '|' + pos;
        if (seen.has(key)) continue;
        seen.add(key);
        const ex = extra.get(word.toLowerCase() + '#' + pos) || extra.get(word.toLowerCase()) || {};
        BUILTIN.push({
          id: `${topic.id}:${word.toLowerCase()}`, word, pos, ipa, meaning, topic: topic.id,
          definition: ex.definition || '', example: ex.example || '',
        });
      }
    }
  })();

  // ------------------------------------------------------------------ state
  function defaultState() {
    return {
      version: 1,
      settings: { newPerDay: 15, direction: 'en-vi', autoSpeak: true, accent: 'en-GB', disabledTopics: [], studyMode: 'game', gameListen: true },
      progress: {},
      custom: [],
      daily: { date: '', newCount: 0, reviewCount: 0 },
      streak: { last: '', count: 0 },
    };
  }
  function normalizeState(s) {
    const d = defaultState();
    return {
      ...d, ...s,
      settings: { ...d.settings, ...(s.settings || {}) },
      daily: { ...d.daily, ...(s.daily || {}) },
      streak: { ...d.streak, ...(s.streak || {}) },
      progress: s.progress || {},
      custom: Array.isArray(s.custom) ? s.custom : [],
    };
  }
  function loadState() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const s = raw ? normalizeState(JSON.parse(raw)) : defaultState();
      for (const p of Object.values(s.progress)) if (p.status !== 'known' && !p.level) p.level = 1;
      return s;
    } catch (e) {
      console.error('Không đọc được dữ liệu đã lưu', e);
      return defaultState();
    }
  }
  let state = loadState();
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
    catch (e) { toast('Không lưu được dữ liệu: ' + e.message); }
  }

  let wordIndex = new Map();
  function rebuildIndex() {
    wordIndex = new Map();
    for (const w of BUILTIN) wordIndex.set(w.id, w);
    for (const w of state.custom) wordIndex.set(w.id, w);
  }
  rebuildIndex();
  const allWords = () => [...wordIndex.values()];
  const getWord = (id) => wordIndex.get(id);
  const statusOf = (w) => state.progress[w.id]?.status || 'new';

  function ensureDay() {
    const t = today();
    if (state.daily.date !== t) {
      state.daily = { date: t, newCount: 0, reviewCount: 0 };
      save();
    }
  }
  function bumpStreak() {
    const t = today();
    if (state.streak.last === t) return;
    state.streak.count = state.streak.last === addDays(t, -1) ? state.streak.count + 1 : 1;
    state.streak.last = t;
  }
  function currentStreak() {
    const t = today();
    return (state.streak.last === t || state.streak.last === addDays(t, -1)) ? state.streak.count : 0;
  }

  // ------------------------------------------------------------------ lịch ôn tập
  function dueWords() {
    const t = today();
    return allWords().filter((w) => { const p = state.progress[w.id]; return p && p.due <= t; });
  }
  function newWordsPool() {
    const off = new Set(state.settings.disabledTopics);
    return BUILTIN.filter((w) => !state.progress[w.id] && !off.has(w.topic));
  }
  function counts() {
    let learning = 0, known = 0;
    for (const id in state.progress) {
      if (!wordIndex.has(id)) continue;
      if (state.progress[id].status === 'known') known++; else learning++;
    }
    return { learning, known };
  }

  /** Ghi nhận kết quả 1 từ. knew = true (nhớ) / false (chưa nhớ).
   *  Chưa thuộc: đúng → lên 1 cấp (không giới hạn số lần/ngày), đúng ở cấp 5 → Đã thuộc; sai → giữ cấp.
   *  Đã thuộc: ôn đúng hạn → giãn lịch; quên → về Chưa thuộc cấp FORGOT_LEVEL. */
  function grade(w, knew) {
    const t = today();
    const p = state.progress[w.id];
    const isNew = !p;
    const np = p ? { ...p } : { status: 'learning', level: 1, box: 0, due: t, seen: 0, lapses: 0, added: t };
    np.seen = (np.seen || 0) + 1;
    np.last = t;
    delete np.failedOn;
    if (np.status !== 'known') {
      np.status = 'learning';
      np.level = np.level || 1;
      if (knew && np.level >= LEVELS) {
        Object.assign(np, { status: 'known', box: 2, due: addDays(t, INTERVALS[2]) });
        delete np.level;
      } else {
        if (knew) np.level++;
        np.due = addDays(t, 1);
      }
    } else if (knew) {
      if (np.due <= t) {
        np.box = Math.min((np.box || 1) + 1, INTERVALS.length - 1);
        np.due = addDays(t, INTERVALS[np.box]);
      } // ôn sớm hơn hạn: giữ nguyên lịch
    } else {
      np.lapses = (np.lapses || 0) + 1;
      Object.assign(np, { status: 'learning', level: FORGOT_LEVEL, box: 0, due: addDays(t, 1) });
    }
    state.progress[w.id] = np;
    if (isNew) state.daily.newCount++; else state.daily.reviewCount++;
    if (session && !knew) session.wrong.add(w.id);
  }

  const levelOf = (id) => { const p = state.progress[id]; return !p ? 0 : p.status === 'known' ? LEVELS + 1 : (p.level || 1); };
  function levelDots(level) {
    let h = '';
    for (let i = 1; i <= LEVELS; i++) h += `<i class="${i <= level ? 'on' : ''}"></i>`;
    return `<span class="lv" title="Cấp ${level}/${LEVELS}">${h}</span>`;
  }

  function setStatus(id, status) {
    const t = today();
    const p = state.progress[id] || { seen: 0, lapses: 0, added: t };
    if (status === 'known') {
      Object.assign(p, { status: 'known', box: 2, due: addDays(t, INTERVALS[2]) });
      delete p.failedOn; delete p.level;
    } else {
      Object.assign(p, { status: 'learning', level: 1, box: 0, due: t });
    }
    state.progress[id] = p;
    save();
  }

  // ------------------------------------------------------------------ phát âm
  let voices = [];
  if ('speechSynthesis' in window) {
    const load = () => { voices = speechSynthesis.getVoices(); };
    load();
    speechSynthesis.onvoiceschanged = load;
  }
  function speak(text, rate = 0.9) {
    if (!('speechSynthesis' in window)) { toast('Trình duyệt không hỗ trợ phát âm'); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const acc = state.settings.accent;
    const sameLang = voices.filter((v) => v.lang.replace('_', '-') === acc);
    const v = sameLang.find((x) => /google|natural|online/i.test(x.name)) || sameLang[0] || voices.find((x) => x.lang.startsWith('en'));
    if (v) u.voice = v;
    u.lang = acc;
    u.rate = rate;
    speechSynthesis.speak(u);
  }

  // ------------------------------------------------------------------ toast
  let toastTimer;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  // ------------------------------------------------------------------ phiên học
  let session = null;

  /** mode: 'game' (luyện nhiều dạng bài) hoặc 'flash' (lật thẻ). Mặc định theo Cài đặt. */
  function startSession(ids, title, mode) {
    mode = mode || state.settings.studyMode || 'game';
    ids = [...new Set(ids.filter((id) => wordIndex.has(id)))];
    if (!ids.length) { toast('Không có từ nào để học.'); return; }
    session = { mode, title, pos: 0, unique: ids, startStatus: {}, startLevel: {}, wrong: new Set(), done: false };
    for (const id of ids) { session.startStatus[id] = statusOf(getWord(id)); session.startLevel[id] = levelOf(id); }
    if (mode === 'game') {
      session.stages = gameStages();
      session.tasks = buildGameTasks(ids, session.stages);
      session.wstate = {};
      for (const id of ids) session.wstate[id] = { pending: session.stages.length, mistakes: 0 };
      session.answer = null;
    } else {
      const dir = state.settings.direction;
      session.queue = ids.slice();
      session.flipped = false;
      session.dirs = {};
      for (const id of ids) session.dirs[id] = dir === 'mixed' ? (Math.random() < 0.5 ? 'en-vi' : 'vi-en') : dir;
    }
    window.scrollTo(0, 0);
    render();
  }

  function dailyIds() {
    const due = shuffle(dueWords());
    const learning = due.filter((w) => state.progress[w.id].status === 'learning');
    const known = due.filter((w) => state.progress[w.id].status === 'known');
    const newLeft = Math.max(0, state.settings.newPerDay - state.daily.newCount);
    const fresh = newWordsPool().slice(0, newLeft);
    return [...learning, ...known, ...fresh].map((w) => w.id);
  }

  function startDaily(mode) {
    startSession(dailyIds(), 'Bài học hôm nay', mode);
  }

  function currentId() { return session.queue[session.pos]; }

  // Space / bấm thẻ: lật qua lật lại. Lần lật đầu tiên hiện 2 nút Chưa thuộc / Đã thuộc.
  function flip() {
    if (!session || session.done || session.mode !== 'flash') return;
    session.flipped = !session.flipped;
    const card = $('.card');
    if (card) card.classList.toggle('flipped', session.flipped);
    if (session.flipped && !session.revealed) {
      session.revealed = true;
      const actions = $('#session-actions');
      if (actions) actions.innerHTML = answerButtons();
      const w = getWord(currentId());
      if (state.settings.autoSpeak && session.dirs[w.id] === 'vi-en') speak(w.word);
    }
  }

  function answer(knew) {
    if (!session || session.done || !session.revealed) return;
    const id = currentId();
    const w = getWord(id);
    grade(w, knew); // mỗi từ chỉ lướt qua 1 lần trong phiên lật thẻ
    bumpStreak();
    save();
    session.pos++;
    session.flipped = false;
    session.revealed = false;
    if (session.pos >= session.queue.length) session.done = true;
    render();
  }

  function endSession() {
    session = null;
    render();
  }

  function cardFaces(w, dir) {
    const speakBtn = `<button class="icon-btn speak" data-action="speak" data-text="${esc(w.word)}" title="Phát âm (S)">🔊</button>`;
    const wordBlock = `<div class="c-word">${esc(w.word)}</div>
      <div class="c-meta">${w.pos ? `<span class="pos">${esc(w.pos)}</span>` : ''}${w.ipa ? `<span class="ipa">/${esc(w.ipa)}/</span>` : ''}</div>`;
    const meaning = `<div class="c-meaning">${esc(w.meaning)}</div>`;
    const example = w.example ? `<div class="c-example">“${highlight(w.example, w.word)}”</div>` : '';
    const lv = session.startLevel[w.id];
    const badge = `<div class="card-lv">${lv === 0 ? '<span class="tag new">Mới</span>' : lv > LEVELS ? '<span class="tag known">Ôn tập</span>' : levelDots(lv)}</div>`;
    if (dir === 'vi-en') {
      return { front: badge + meaning, back: badge + speakBtn + wordBlock + '<hr>' + meaning + example };
    }
    return { front: badge + speakBtn + wordBlock, back: badge + speakBtn + wordBlock + '<hr>' + meaning + example };
  }

  function answerButtons() {
    return `<div class="answer-row">
      <button class="btn btn-soft-red" data-action="answer" data-knew="0">Chưa thuộc <kbd>1</kbd></button>
      <button class="btn btn-soft-green" data-action="answer" data-knew="1">Đã thuộc <kbd>2</kbd></button>
    </div>`;
  }

  function sessionTop(done, total) {
    const pct = total ? Math.round((done / total) * 100) : 0;
    return `<div class="session-top">
        <button class="icon-btn" data-action="end-session" title="Thoát (Esc)">✕</button>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <span class="session-count">${Math.min(done + 1, total)}/${total}</span>
      </div>`;
  }

  function renderSession(app) {
    if (session.done) { renderSummary(app); return; }
    if (session.mode === 'game') { renderGame(app); return; }
    const id = currentId();
    const w = getWord(id);
    const dir = session.dirs[id];
    const f = cardFaces(w, dir);
    app.innerHTML = `<div class="session">
      ${sessionTop(session.pos, session.queue.length)}
      <div class="card-wrap">
        <div class="card ${session.flipped ? 'flipped' : ''}" data-action="flip">
          <div class="face front">${f.front}</div>
          <div class="face back">${f.back}</div>
        </div>
      </div>
      <div id="session-actions">
        ${session.revealed ? answerButtons() : `<button class="btn btn-primary btn-xl btn-block" data-action="flip">Lật thẻ <kbd>Space</kbd></button>`}
      </div>
    </div>`;
    if (state.settings.autoSpeak && dir === 'en-vi' && !session.revealed) speak(w.word);
  }

  function renderSummary(app) {
    let known = 0, learning = 0, ups = 0;
    for (const id of session.unique) {
      const now = levelOf(id);
      if (now > LEVELS) known++; else learning++;
      if (now > session.startLevel[id] && session.startLevel[id] > 0) ups++;
    }
    const wrong = [...session.wrong].filter((id) => wordIndex.has(id));
    app.innerHTML = `<div class="session"><div class="card-box summary">
      <div class="big">🎉</div>
      <h2>Hoàn thành!</h2>
      <div class="summary-grid">
        <div><div class="v green">${known}</div><div class="l">Đã thuộc</div></div>
        <div><div class="v amber">${learning}</div><div class="l">Chưa thuộc</div></div>
      </div>
      ${ups ? `<p class="muted summary-ups">⬆ ${ups} từ lên cấp</p>` : ''}
      <div class="summary-actions">
        ${wrong.length ? `<button class="btn" data-action="retry-missed" data-mode="${session.mode}" data-ids="${esc(wrong.join('\n'))}">Luyện lại ${wrong.length} từ sai</button>` : ''}
        <button class="btn btn-primary" data-action="end-session">Xong <kbd>Enter</kbd></button>
      </div>
    </div></div>`;
  }

  // ------------------------------------------------------------------ chế độ game
  // Mỗi từ được luyện 3–4 lần theo độ khó tăng dần:
  //   1. choice     — trắc nghiệm từ ↔ nghĩa tiếng Việt
  //   2. definition — đọc định nghĩa tiếng Anh (hoặc câu ví dụ có chỗ trống) → chọn từ
  //   3. listen     — nghe phát âm, gõ lại từ (bật/tắt trong Cài đặt)
  //   4. spell      — nhìn nghĩa, viết lại từ
  // Từ mới có thẻ giới thiệu trước. Làm đúng tất cả ngay lần đầu → "Đã thuộc"; sai lần nào → "Chưa thuộc".
  // Câu sai sẽ được hỏi lại 1 lần nữa ở cuối nhóm để luyện thêm.
  const canSpeak = 'speechSynthesis' in window;
  function gameStages() {
    return ['choice', 'definition', ...(state.settings.gameListen && canSpeak ? ['listen'] : []), 'spell'];
  }
  const GAME_CHUNK = 5;      // luyện theo nhóm 5 từ để các lần lặp cách nhau vài câu
  const RETRY_GAP = 4;
  const STAGE_INFO = {
    intro: { label: 'Từ mới' },
    choice: { label: 'Trắc nghiệm' },
    definition: { label: 'Đọc định nghĩa tiếng Anh' },
    listen: { label: 'Nghe rồi viết' },
    spell: { label: 'Viết lại từ' },
  };

  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordRegex = (word) => new RegExp('(^|[^A-Za-z])(' + reEsc(word.trim()).replace(/\s+/g, '\\s+') + '[a-z]*)', 'i');
  function cloze(example, word) {
    if (!example) return null;
    const re = wordRegex(word);
    return re.test(example) ? example.replace(re, (m, pre) => pre + '_____') : null;
  }
  function highlight(example, word) {
    const m = example.match(wordRegex(word));
    if (!m) return esc(example);
    const start = m.index + m[1].length;
    const end = start + m[2].length;
    return esc(example.slice(0, start)) + '<b>' + esc(example.slice(start, end)) + '</b>' + esc(example.slice(end));
  }
  const normAns = (s) => String(s || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  const looseAns = (s) => normAns(s).replace(/[\s'-]/g, '');

  function buildGameTasks(ids, stages) {
    const tasks = [];
    for (let i = 0; i < ids.length; i += GAME_CHUNK) {
      const chunk = ids.slice(i, i + GAME_CHUNK);
      for (const id of chunk) { const p = state.progress[id]; if (!p || !p.seen) tasks.push({ type: 'intro', id }); }
      for (const stage of stages) {
        const order = shuffle(chunk);
        // tránh 1 từ xuất hiện 2 lần liền nhau giữa hai dạng bài
        if (order.length > 1 && tasks.length && tasks[tasks.length - 1].id === order[0]) order.push(order.shift());
        for (const id of order) tasks.push({ type: stage, id });
      }
    }
    return tasks;
  }

  /** Chọn n từ gây nhiễu: ưu tiên cùng chủ đề + cùng từ loại; không trùng từ/nghĩa với đáp án. */
  function pickDistractors(w, n, field) {
    const usedVal = new Set([norm(w[field])]);
    const usedWord = new Set([w.word.toLowerCase()]);
    const pool = allWords().filter((x) => x.id !== w.id);
    const tiers = [(x) => x.topic === w.topic && x.pos === w.pos, (x) => x.topic === w.topic, (x) => x.pos === w.pos, () => true];
    const out = [];
    for (const tier of tiers) {
      for (const x of shuffle(pool.filter(tier))) {
        if (out.length >= n) break;
        const v = norm(x[field]);
        if (usedVal.has(v) || usedWord.has(x.word.toLowerCase())) continue;
        usedVal.add(v); usedWord.add(x.word.toLowerCase()); out.push(x);
      }
      if (out.length >= n) break;
    }
    return out;
  }

  function prepareTask(t) {
    const w = getWord(t.id);
    if (t.type === 'choice') {
      const d = state.settings.direction;
      t.dir = d === 'mixed' ? (Math.random() < 0.5 ? 'en-vi' : 'vi-en') : d;
      t.options = shuffle([w, ...pickDistractors(w, 3, t.dir === 'en-vi' ? 'meaning' : 'word')]).map((x) => x.id);
    } else if (t.type === 'definition') {
      t.prompt = w.definition ? 'def' : (cloze(w.example, w.word) ? 'cloze' : 'meaning');
      t.options = shuffle([w, ...pickDistractors(w, 3, 'word')]).map((x) => x.id);
    }
    t.prepared = true;
  }

  function gameSubmit(correct, extra = {}) {
    if (!session || session.answer) return;
    const t = session.tasks[session.pos];
    const w = getWord(t.id);
    const ws = session.wstate[t.id];
    session.answer = { correct, ...extra };
    if (!correct || extra.hinted) ws.mistakes++;
    if (!correct && !t.retry) {
      ws.pending++;
      session.tasks.splice(Math.min(session.tasks.length, session.pos + 1 + RETRY_GAP), 0, { type: t.type, id: t.id, retry: true });
    }
    ws.pending--;
    if (ws.pending === 0) {
      grade(w, ws.mistakes === 0);
      bumpStreak();
      save();
    }
    renderGame($('#view'));
    if (state.settings.autoSpeak) speak(w.word);
  }

  function gameNext() {
    if (!session || session.done) return;
    const t = session.tasks[session.pos];
    if (t.type !== 'intro' && !session.answer) return;
    session.answer = null;
    session.pos++;
    if (session.pos >= session.tasks.length) session.done = true;
    render();
  }

  function wordInfoBlock(w, withSpeak = true) {
    return `<div class="fb-word">
        <b>${esc(w.word)}</b>
        ${w.pos ? `<span class="pos">${esc(w.pos)}</span>` : ''}
        ${w.ipa ? `<span class="ipa">/${esc(w.ipa)}/</span>` : ''}
        ${withSpeak ? `<button class="icon-btn" data-action="speak" data-text="${esc(w.word)}" title="Phát âm (S)">🔊</button>` : ''}
        <span class="fb-mean">— ${esc(w.meaning)}</span>
      </div>
      ${w.definition ? `<div class="fb-def">${esc(w.definition)}</div>` : ''}
      ${w.example ? `<div class="fb-ex">“${highlight(w.example, w.word)}”</div>` : ''}`;
  }

  function renderGame(app) {
    if (session.done) { renderSummary(app); return; }
    const t = session.tasks[session.pos];
    if (!t.prepared) prepareTask(t);
    const w = getWord(t.id);
    const a = session.answer;
    const info = STAGE_INFO[t.type];
    const label = t.type === 'intro'
      ? `<span class="tag new">Từ mới</span>`
      : `<span class="g-step">${info.label}</span><span class="g-count">lần ${session.stages.indexOf(t.type) + 1}/${session.stages.length}${t.retry ? ' · làm lại' : ''}</span>`;
    let body = '';

    if (t.type === 'intro') {
      body = `<div class="game-card intro">
          <div class="g-label">${label}</div>
          <button class="icon-btn speak" data-action="speak" data-text="${esc(w.word)}" title="Phát âm (S)">🔊</button>
          <div class="c-word">${esc(w.word)}</div>
          <div class="c-meta">${w.pos ? `<span class="pos">${esc(w.pos)}</span>` : ''}${w.ipa ? `<span class="ipa">/${esc(w.ipa)}/</span>` : ''}</div>
          <div class="c-meaning" style="margin-top:14px">${esc(w.meaning)}</div>
          ${w.definition ? `<div class="c-def">${esc(w.definition)}</div>` : ''}
          ${w.example ? `<div class="c-example">“${highlight(w.example, w.word)}”</div>` : ''}
        </div>
        <div class="g-actions"><button class="btn btn-primary btn-block" data-action="g-next">Đã nhớ, bắt đầu luyện ▶ <small><kbd>Enter</kbd></small></button></div>`;
    } else if (t.type === 'choice' || t.type === 'definition') {
      let prompt, question;
      if (t.type === 'choice' && t.dir === 'en-vi') {
        prompt = `<button class="icon-btn speak" data-action="speak" data-text="${esc(w.word)}">🔊</button>
          <div class="c-word">${esc(w.word)}</div>
          <div class="c-meta">${w.pos ? `<span class="pos">${esc(w.pos)}</span>` : ''}${w.ipa ? `<span class="ipa">/${esc(w.ipa)}/</span>` : ''}</div>`;
        question = 'Chọn nghĩa đúng';
      } else if (t.type === 'choice') {
        prompt = `<div class="c-meaning">${esc(w.meaning)}</div>${w.pos ? `<div class="c-meta"><span class="pos">${esc(w.pos)}</span></div>` : ''}`;
        question = 'Chọn từ tiếng Anh đúng';
      } else if (t.prompt === 'def') {
        prompt = `<button class="icon-btn speak" data-action="speak" data-text="${esc(w.definition)}" title="Nghe định nghĩa">🔊</button>
          <div class="g-def">${esc(w.definition)}</div>`;
        question = 'Từ nào có nghĩa như trên?';
      } else if (t.prompt === 'cloze') {
        prompt = `<div class="g-def">${esc(cloze(w.example, w.word))}</div>`;
        question = 'Chọn từ điền vào chỗ trống';
      } else {
        prompt = `<div class="c-meaning">${esc(w.meaning)}</div>`;
        question = 'Chọn từ tiếng Anh đúng';
      }
      const showMeaning = t.type === 'choice' && t.dir === 'en-vi';
      const opts = t.options.map((oid, i) => {
        const o = getWord(oid);
        let cls = '';
        if (a) cls = oid === w.id ? 'correct' : (oid === a.chosen ? 'wrong' : 'dim');
        return `<button class="opt ${cls}" data-action="g-choose" data-id="${esc(oid)}" ${a ? 'disabled' : ''}>
            <kbd>${i + 1}</kbd><span>${esc(showMeaning ? o.meaning : o.word)}</span></button>`;
      }).join('');
      body = `<div class="game-card">
          <div class="g-label">${label}</div>
          <div class="g-prompt">${prompt}</div>
          <div class="g-question">${question}</div>
        </div>
        <div class="options">${opts}</div>`;
    } else if (t.type === 'spell' || t.type === 'listen') {
      const listen = t.type === 'listen';
      const hint = t.hint || 0;
      const letters = [...w.word].map((ch, i) => {
        if (/\s/.test(ch)) return '<span class="sp"></span>';
        if (!/[A-Za-z]/.test(ch)) return `<span class="lt">${esc(ch)}</span>`;
        const idx = [...w.word.slice(0, i)].filter((c) => /[A-Za-z]/.test(c)).length;
        return `<span class="lt">${idx < hint ? esc(ch) : '_'}</span>`;
      }).join('');
      const letterCount = [...w.word].filter((c) => /[A-Za-z]/.test(c)).length;
      body = `<div class="game-card">
          <div class="g-label">${label}</div>
          <div class="g-prompt">
            ${listen
              ? `<div class="listen-btns">
                  <button class="listen-big" type="button" data-action="g-listen" data-text="${esc(w.word)}" title="Nghe lại">🔊</button>
                  <button class="listen-slow" type="button" data-action="g-listen" data-text="${esc(w.word)}" data-rate="0.55" title="Nghe chậm">🐢</button>
                </div>`
              : `<div class="c-meaning">${esc(w.meaning)}</div>`}
            <div class="c-meta">${w.pos ? `<span class="pos">${esc(w.pos)}</span>` : ''}<span>${letterCount} chữ cái</span></div>
            <div class="letters">${letters}</div>
          </div>
          <div class="g-question">${listen ? 'Nghe và gõ lại từ bạn nghe được' : 'Viết lại từ tiếng Anh'}</div>
        </div>
        <form class="spell-form" id="spell-form" autocomplete="off">
          <input class="input spell-input ${a ? (a.correct ? 'ok' : 'bad') : ''}" id="spell-input" name="answer"
            autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Gõ từ tiếng Anh..." value="${esc(a ? a.typed : (t.draft || ''))}" ${a ? 'disabled' : ''}>
          ${a ? '' : `<div class="btn-row">
            <button class="btn btn-primary" type="submit">Kiểm tra <small><kbd>Enter</kbd></small></button>
            ${listen ? '' : `<button class="btn" type="button" data-action="g-listen" data-text="${esc(w.word)}">🔊 Nghe</button>`}
            <button class="btn" type="button" data-action="g-hint">💡 Gợi ý</button>
            <button class="btn btn-ghost" type="button" data-action="g-giveup">Không biết</button>
          </div>`}
        </form>`;
    }

    let feedback = '';
    if (a) {
      let title = a.correct ? (a.hinted ? '✓ Đúng (có dùng gợi ý)' : '✓ Chính xác!') : '✗ Chưa đúng';
      let note = '';
      const typing = t.type === 'spell' || t.type === 'listen';
      if (typing && !a.correct) note = `<div class="fb-note">${a.typed ? `Bạn viết: <s>${esc(a.typed)}</s> → ` : ''}Đáp án: <b>${esc(w.word)}</b></div>`;
      if (typing && a.correct && a.loose) note = `<div class="fb-note">Cách viết chuẩn: <b>${esc(w.word)}</b></div>`;
      feedback = `<div class="feedback ${a.correct ? 'ok' : 'bad'}">
          <div class="fb-title">${title}</div>
          ${note}
          ${wordInfoBlock(w)}
          <button class="btn ${a.correct ? 'btn-green' : 'btn-primary'} btn-block" data-action="g-next">Tiếp tục <small><kbd>Enter</kbd></small></button>
        </div>`;
    }

    app.innerHTML = `<div class="session game" data-task="${esc(t.id)}" data-type="${t.type}">
        ${sessionTop(session.pos, session.tasks.length)}
        ${body}
        ${feedback}
      </div>`;

    if (!a) {
      if (t.type === 'spell' || t.type === 'listen') {
        const inp = $('#spell-input');
        if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
        if (t.type === 'listen' && !t.played) { t.played = true; speak(w.word); }
      } else if (state.settings.autoSpeak && (t.type === 'intro' || (t.type === 'choice' && t.dir === 'en-vi'))) {
        speak(w.word);
      }
    } else {
      const fb = $('.feedback');
      if (fb && fb.scrollIntoView) fb.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  function gameChoose(id) {
    const t = session.tasks[session.pos];
    gameSubmit(id === t.id, { chosen: id });
  }

  function gameSpellSubmit() {
    const t = session.tasks[session.pos];
    const w = getWord(t.id);
    const typed = $('#spell-input').value;
    if (!typed.trim()) { toast('Hãy gõ từ, hoặc bấm "Không biết".'); return; }
    const exact = normAns(typed) === normAns(w.word);
    const loose = !exact && looseAns(typed) === looseAns(w.word);
    gameSubmit(exact || loose, { typed, loose, hinted: !!t.hint });
  }

  function gameHint() {
    const t = session.tasks[session.pos];
    const w = getWord(t.id);
    const total = [...w.word].filter((c) => /[A-Za-z]/.test(c)).length;
    const inp = $('#spell-input');
    if (inp) t.draft = inp.value;
    t.hint = Math.min((t.hint || 0) + 1, Math.max(1, total - 1));
    renderGame($('#view'));
  }

  // ------------------------------------------------------------------ view: Hôm nay
  function modeSwitch() {
    const mode = state.settings.studyMode === 'flash' ? 'flash' : 'game';
    return `<div class="seg">
        <button class="${mode === 'game' ? 'on' : ''}" data-action="set-mode" data-mode="game">🎮 Game</button>
        <button class="${mode === 'flash' ? 'on' : ''}" data-action="set-mode" data-mode="flash">🃏 Lật thẻ</button>
      </div>`;
  }

  function viewToday(app) {
    const t = today();
    const c = counts();
    const due = dueWords();
    const pool = newWordsPool();
    const newLeft = Math.min(Math.max(0, state.settings.newPerDay - state.daily.newCount), pool.length);
    const total = due.length + newLeft;
    const tomorrow = addDays(t, 1);
    const dueTomorrow = allWords().filter((w) => { const p = state.progress[w.id]; return p && p.due > t && p.due <= tomorrow; }).length;
    const builtinKnown = BUILTIN.filter((w) => state.progress[w.id]?.status === 'known').length;
    const builtinLearning = BUILTIN.filter((w) => state.progress[w.id]?.status === 'learning').length;
    const kPct = (builtinKnown / BUILTIN.length) * 100;
    const lPct = (builtinLearning / BUILTIN.length) * 100;

    const main = total > 0
      ? `<div class="today-num">${total}</div>
         <div class="today-sub">từ cần học hôm nay</div>
         <div class="today-break">${[due.length ? `${due.length} ôn lại` : '', newLeft ? `${newLeft} từ mới` : ''].filter(Boolean).join(' · ')}</div>
         <button class="btn btn-primary btn-xl" data-action="start-daily">Bắt đầu</button>`
      : `<div class="today-num done">✓</div>
         <div class="today-sub">Đã xong bài hôm nay</div>
         <div class="today-break">Ngày mai ôn ${dueTomorrow} từ</div>`;

    const tiles = [
      pool.length ? `<button class="tile" data-action="more-new"><span class="tile-ic">✨</span><span class="tile-t">10 từ mới</span></button>` : '',
      c.learning ? `<button class="tile" data-action="cram-learning"><span class="tile-ic">📕</span><span class="tile-t">Từ chưa thuộc</span><span class="tile-n">${c.learning}</span></button>` : '',
      c.known ? `<button class="tile" data-action="review-known"><span class="tile-ic">🔁</span><span class="tile-t">Ôn từ đã thuộc</span><span class="tile-n">${Math.min(20, c.known)}</span></button>` : '',
    ].filter(Boolean).join('');

    app.innerHTML = `
      <section class="card-box today">
        <div class="today-top">${modeSwitch()}<span class="streak" title="Số ngày học liên tiếp">🔥 ${currentStreak()}</span></div>
        ${main}
      </section>
      ${tiles ? `<h2 class="sec-title">Luyện thêm</h2><div class="tiles">${tiles}</div>` : ''}
      <h2 class="sec-title">Tiến độ</h2>
      <div class="card-box">
        <div class="bar thick"><i class="k" style="width:${kPct}%"></i><i class="l" style="width:${lPct}%"></i></div>
        <div class="legend">
          <span><i class="dot known"></i>${builtinKnown} đã thuộc</span>
          <span><i class="dot learning"></i>${builtinLearning} chưa thuộc</span>
          <span class="muted">${BUILTIN.length} từ</span>
        </div>
      </div>`;
  }

  // ------------------------------------------------------------------ view: Sổ từ (Chưa thuộc / Đã thuộc)
  const listFilter = { learning: { q: '', topic: '', level: 0, limit: LIST_PAGE }, known: { q: '', topic: '', level: 0, limit: LIST_PAGE } };

  function listWords(kind) {
    const f = listFilter[kind];
    const q = norm(f.q);
    return allWords()
      .filter((w) => statusOf(w) === kind)
      .filter((w) => !f.topic || w.topic === f.topic)
      .filter((w) => !f.level || levelOf(w.id) === f.level)
      .filter((w) => !q || norm(w.word).includes(q) || norm(w.meaning).includes(q))
      .sort((a, b) => kind === 'learning'
        ? levelOf(a.id) - levelOf(b.id) || a.word.localeCompare(b.word)
        : (state.progress[a.id].due || '').localeCompare(state.progress[b.id].due || '') || a.word.localeCompare(b.word));
  }

  function topicOptions(selected, { includeAll = false, onlyUsed = null } = {}) {
    const opts = [];
    if (includeAll) opts.push(`<option value="">Tất cả chủ đề</option>`);
    const list = [CUSTOM_TOPIC, ...TOPICS].filter((t) => !onlyUsed || onlyUsed.has(t.id));
    for (const t of list) opts.push(`<option value="${esc(t.id)}" ${t.id === selected ? 'selected' : ''}>${esc(t.name)}</option>`);
    return opts.join('');
  }

  function viewList(app, kind) {
    const f = listFilter[kind];
    const c = counts();
    const used = new Set(allWords().filter((w) => statusOf(w) === kind).map((w) => w.topic));
    app.innerHTML = `
      <div class="tabs">
        <a href="#/learning" class="${kind === 'learning' ? 'on' : ''}">Chưa thuộc <em>${c.learning}</em></a>
        <a href="#/known" class="${kind === 'known' ? 'on' : ''}">Đã thuộc <em>${c.known}</em></a>
      </div>
      <div class="toolbar">
        <input class="input search" data-input="list-q" data-kind="${kind}" placeholder="Tìm từ hoặc nghĩa" value="${esc(f.q)}">
        <select class="input" data-change="list-topic" data-kind="${kind}">${topicOptions(f.topic, { includeAll: true, onlyUsed: used })}</select>
        <button class="btn btn-primary" data-action="cram-list" data-kind="${kind}">▶ Ôn</button>
      </div>
      ${kind === 'learning' ? levelChips() : ''}
      <div id="list-body"></div>`;
    renderListBody(kind);
  }

  function levelChips() {
    const cnt = Array(LEVELS + 1).fill(0);
    for (const w of allWords()) if (statusOf(w) === 'learning') cnt[levelOf(w.id)]++;
    const cur = listFilter.learning.level;
    let h = `<button class="chip ${cur ? '' : 'on'}" data-action="list-level" data-level="0">Tất cả</button>`;
    for (let i = 1; i <= LEVELS; i++) h += `<button class="chip ${cur === i ? 'on' : ''}" data-action="list-level" data-level="${i}">Cấp ${i} <em>${cnt[i]}</em></button>`;
    return `<div class="chips">${h}</div>`;
  }

  function renderListBody(kind) {
    const body = $('#list-body');
    if (!body) return;
    const f = listFilter[kind];
    const words = listWords(kind);
    if (!words.length) {
      const anyAtAll = allWords().some((w) => statusOf(w) === kind);
      body.innerHTML = `<div class="empty">${anyAtAll ? 'Không tìm thấy' : 'Chưa có từ nào'}</div>`;
      return;
    }
    const shown = words.slice(0, f.limit);
    body.innerHTML = `<div class="list">${shown.map((w) => listRow(w, kind)).join('')}</div>
      ${words.length > shown.length ? `<div class="more"><button class="btn" data-action="list-more" data-kind="${kind}">Xem thêm (${words.length - shown.length})</button></div>` : ''}`;
  }

  function listRow(w, kind) {
    return `<div class="row">
      <div class="row-main">
        <div class="row-word">
          <b>${esc(w.word)}</b>
          ${w.ipa ? `<span class="ipa">/${esc(w.ipa)}/</span>` : ''}
          <button class="icon-btn" data-action="speak" data-text="${esc(w.word)}" title="Phát âm">🔊</button>
          ${kind === 'learning' ? levelDots(levelOf(w.id)) : ''}
        </div>
        <div class="row-mean">${esc(w.meaning)}</div>
        ${w.example ? `<div class="row-ex">${highlight(w.example, w.word)}</div>` : ''}
      </div>
      <div class="row-actions">
        ${kind === 'learning'
          ? `<button class="btn btn-sm" data-action="move" data-id="${esc(w.id)}" data-to="known" title="Chuyển sang Đã thuộc">✓ Thuộc</button>`
          : `<button class="btn btn-sm" data-action="move" data-id="${esc(w.id)}" data-to="learning" title="Chuyển về Chưa thuộc">↩ Quên</button>`}
        ${w.custom
          ? `<a class="icon-btn" href="#/add?edit=${encodeURIComponent(w.id)}" title="Sửa">✏️</a>`
          : `<button class="icon-btn muted" data-action="reset-word" data-id="${esc(w.id)}" title="Bỏ khỏi danh sách">↺</button>`}
      </div>
    </div>`;
  }

  // ------------------------------------------------------------------ view: Chủ đề
  let openTopic = null;

  function topicStats(topicId) {
    const words = allWords().filter((w) => w.topic === topicId);
    let known = 0, learning = 0;
    for (const w of words) { const s = statusOf(w); if (s === 'known') known++; else if (s === 'learning') learning++; }
    return { total: words.length, known, learning, fresh: words.length - known - learning, words };
  }

  function viewTopics(app) {
    const off = new Set(state.settings.disabledTopics);
    const customStats = topicStats('custom');
    let html = '';
    for (const g of [1, 2]) {
      html += `<h2 class="sec-title">${GROUP_INFO[g].label}</h2><div class="topic-grid">`;
      for (const t of TOPICS.filter((x) => x.group === g)) html += topicCard(t, topicStats(t.id), off.has(t.id));
      html += `</div>`;
    }
    if (customStats.total) {
      html += `<h2 class="sec-title">${GROUP_INFO[0].label}</h2><div class="topic-grid">${topicCard(CUSTOM_TOPIC, customStats, false, true)}</div>`;
    }
    app.innerHTML = html;
  }

  function topicCard(t, s, isOff, isCustom = false) {
    const kPct = s.total ? (s.known / s.total) * 100 : 0;
    const lPct = s.total ? (s.learning / s.total) * 100 : 0;
    const isOpen = openTopic === t.id;
    return `<div class="topic ${isOff ? 'off' : ''}">
      <div class="topic-top">
        <h3>${esc(t.name)}</h3>
        ${isCustom ? '' : `<label class="switch" title="Lấy từ mới chủ đề này vào bài hằng ngày"><input type="checkbox" data-change="toggle-topic" data-id="${esc(t.id)}" ${isOff ? '' : 'checked'}><span class="sw"></span></label>`}
      </div>
      <div class="bar"><i class="k" style="width:${kPct}%"></i><i class="l" style="width:${lPct}%"></i></div>
      <div class="topic-foot">
        <span class="muted small">${s.known}/${s.total}</span>
        <div class="actions">
          <button class="btn btn-sm btn-primary" data-action="study-topic" data-id="${esc(t.id)}" ${s.fresh + s.learning ? '' : 'disabled'}>Học</button>
          <button class="btn btn-sm" data-action="review-topic" data-id="${esc(t.id)}" ${s.known + s.learning ? '' : 'disabled'}>Ôn</button>
          <button class="icon-btn" data-action="open-topic" data-id="${esc(t.id)}" title="Xem từ">${isOpen ? '▲' : '▼'}</button>
        </div>
      </div>
      ${isOpen ? `<div class="topic-words">${s.words.map((w) => {
        const st = statusOf(w);
        return `<div class="tw"><span class="dot ${st}"></span>
          <span class="w">${esc(w.word)}</span><span class="m">${esc(w.meaning)}</span>
          <button class="icon-btn" data-action="speak" data-text="${esc(w.word)}">🔊</button>
          ${st === 'new' ? `<button class="btn btn-sm btn-ghost" data-action="move" data-id="${esc(w.id)}" data-to="known" title="Tôi đã biết từ này">Đã biết</button>` : ''}
        </div>`;
      }).join('')}</div>` : ''}
    </div>`;
  }

  // ------------------------------------------------------------------ view: Thêm từ
  function viewAdd(app, params) {
    const editId = params.get('edit');
    const editing = editId ? state.custom.find((w) => w.id === editId) : null;
    const w = editing || { word: '', pos: '', ipa: '', meaning: '', definition: '', example: '', topic: 'custom' };
    const customs = state.custom.slice().reverse();
    app.innerHTML = `
      <form class="card-box" id="word-form" autocomplete="off">
        <h2 class="box-title">${editing ? 'Sửa từ' : 'Thêm từ mới'}</h2>
        <input type="hidden" name="editId" value="${esc(editing ? editing.id : '')}">
        <div class="form-grid">
          <input class="input" name="word" required value="${esc(w.word)}" placeholder="Từ tiếng Anh *">
          <input class="input" name="meaning" required value="${esc(w.meaning)}" placeholder="Nghĩa tiếng Việt *">
        </div>
        <details class="more-fields" ${editing ? 'open' : ''}>
          <summary>Thêm chi tiết</summary>
          <div class="form-grid">
            <select class="input" name="pos" title="Từ loại"><option value="">Từ loại</option>${POS_OPTIONS.map((p) => `<option ${p === w.pos ? 'selected' : ''}>${p}</option>`).join('')}</select>
            <input class="input" name="ipa" value="${esc(w.ipa)}" placeholder="Phiên âm">
            <input class="input full" name="example" value="${esc(w.example)}" placeholder="Câu ví dụ">
            <input class="input full" name="definition" value="${esc(w.definition || '')}" placeholder="Định nghĩa tiếng Anh">
            <select class="input" name="topic" title="Chủ đề">${topicOptions(w.topic)}</select>
          </div>
        </details>
        <div class="btn-row">
          <button class="btn btn-primary" type="submit">${editing ? 'Lưu' : 'Thêm'}</button>
          ${editing ? `<a class="btn" href="#/add">Hủy</a>
            <button class="btn btn-ghost btn-danger-text" type="button" data-action="delete-custom" data-id="${esc(editing.id)}">Xóa từ</button>` : ''}
        </div>
      </form>

      ${editing ? '' : `<details class="card-box fold">
        <summary>Thêm nhiều từ cùng lúc</summary>
        <p class="small muted">Mỗi dòng: <code>từ | nghĩa</code> hoặc <code>từ | từ loại | nghĩa</code></p>
        <textarea class="input" id="bulk-text" placeholder="sustainable | adj | bền vững&#10;carbon footprint | lượng khí thải carbon"></textarea>
        <div class="btn-row">
          <select class="input" id="bulk-topic">${topicOptions('custom')}</select>
          <button class="btn btn-primary" data-action="bulk-add">Thêm tất cả</button>
        </div>
      </details>`}

      ${customs.length ? `<h2 class="sec-title">Từ của bạn · ${customs.length}</h2>
        <div class="list">${customs.map((cw) => `<div class="row"><div class="row-main">
            <div class="row-word"><b>${esc(cw.word)}</b><span class="dot ${statusOf(cw)}"></span></div>
            <div class="row-mean">${esc(cw.meaning)}</div>
          </div>
          <div class="row-actions">
            <a class="icon-btn" href="#/add?edit=${encodeURIComponent(cw.id)}" title="Sửa">✏️</a>
            <button class="icon-btn" data-action="delete-custom" data-id="${esc(cw.id)}" title="Xóa">🗑️</button>
          </div></div>`).join('')}</div>` : ''}`;
  }

  function findDuplicate(word, exceptId) {
    const k = word.trim().toLowerCase();
    return allWords().find((w) => w.word.toLowerCase() === k && w.id !== exceptId);
  }

  function addCustomWord({ word, pos = '', ipa = '', meaning, definition = '', example = '', topic = 'custom' }) {
    const t = today();
    const id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const w = { id, word: word.trim(), pos: pos.trim(), ipa: ipa.trim().replace(/^\/|\/$/g, ''), meaning: meaning.trim(), definition: definition.trim(), example: example.trim(), topic: TOPIC_BY_ID[topic] ? topic : 'custom', custom: true, createdAt: t };
    state.custom.push(w);
    state.progress[id] = { status: 'learning', level: 1, box: 0, due: t, seen: 0, lapses: 0, added: t };
    return w;
  }

  function onSubmitWord(form) {
    const data = Object.fromEntries(new FormData(form).entries());
    if (!data.word.trim() || !data.meaning.trim()) { toast('Cần nhập từ và nghĩa.'); return; }
    if (data.editId) {
      const w = state.custom.find((x) => x.id === data.editId);
      if (!w) return;
      Object.assign(w, { word: data.word.trim(), pos: data.pos, ipa: data.ipa.trim().replace(/^\/|\/$/g, ''), meaning: data.meaning.trim(), definition: data.definition.trim(), example: data.example.trim(), topic: data.topic });
      save(); rebuildIndex();
      toast('Đã lưu.');
      location.hash = '#/add';
      return;
    }
    const dup = findDuplicate(data.word);
    if (dup && !confirm(`"${dup.word}" đã có (nghĩa: ${dup.meaning}). Vẫn thêm?`)) return;
    addCustomWord(data);
    save(); rebuildIndex();
    toast(`Đã thêm "${data.word.trim()}"`);
    render();
    setTimeout(() => { const i = $('#word-form [name=word]'); if (i) i.focus(); }, 0);
  }

  function bulkAdd() {
    const text = $('#bulk-text').value;
    const topic = $('#bulk-topic').value;
    let added = 0, skipped = 0, bad = 0;
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const parts = line.split(/\s*[|\t]\s*/).filter((x) => x !== '');
      let w;
      if (parts.length === 2) w = { word: parts[0], meaning: parts[1] };
      else if (parts.length === 3) w = { word: parts[0], pos: parts[1], meaning: parts[2] };
      else if (parts.length >= 4) w = { word: parts[0], pos: parts[1], ipa: parts[2], meaning: parts.slice(3).join(', ') };
      else { bad++; continue; }
      if (findDuplicate(w.word)) { skipped++; continue; }
      addCustomWord({ ...w, topic });
      added++;
    }
    save(); rebuildIndex();
    toast(`Đã thêm ${added} từ${skipped ? `, bỏ qua ${skipped} từ trùng` : ''}${bad ? `, ${bad} dòng sai` : ''}`);
    render();
  }

  // ------------------------------------------------------------------ view: Cài đặt
  function viewSettings(app) {
    const s = state.settings;
    const sel = (key, opts) => `<select class="input" data-change="setting" data-key="${key}">${opts.map(([v, l]) => `<option value="${v}" ${s[key] === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    const chk = (key) => `<label class="switch"><input type="checkbox" data-change="setting" data-key="${key}" ${s[key] ? 'checked' : ''}><span class="sw"></span></label>`;
    app.innerHTML = `
      <div class="card-box">
        <div class="setting"><span>Từ mới mỗi ngày</span>
          <input class="input num" type="number" min="0" max="100" data-change="setting" data-key="newPerDay" value="${s.newPerDay}"></div>
        <div class="setting"><span>Chiều câu hỏi</span>${sel('direction', [['en-vi', 'Anh → Việt'], ['vi-en', 'Việt → Anh'], ['mixed', 'Trộn']])}</div>
        <div class="setting"><span>Bài "Nghe rồi viết"</span>${chk('gameListen')}</div>
        <div class="setting"><span>Tự phát âm</span>${chk('autoSpeak')}</div>
        <div class="setting"><span>Giọng đọc</span>${sel('accent', [['en-GB', 'Anh (UK)'], ['en-US', 'Mỹ (US)'], ['en-AU', 'Úc (AU)']])}</div>
      </div>
      <h2 class="sec-title">Sao lưu</h2>
      <div class="card-box">
        <div class="btn-row">
          <button class="btn" data-action="export">⬇️ Xuất file</button>
          <label class="btn">⬆️ Nhập file<input type="file" accept="application/json,.json" data-change="import" hidden></label>
          <button class="btn btn-ghost btn-danger-text" data-action="reset-all">Xóa tiến độ</button>
        </div>
      </div>
      <p class="small muted center kbd-hint">Phím tắt: <kbd>Space</kbd> lật · <kbd>1</kbd> <kbd>2</kbd> trả lời · <kbd>S</kbd> nghe · <kbd>Esc</kbd> thoát</p>`;
  }

  function exportData() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ielts-vocab-backup-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function importData(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        if (!data || typeof data !== 'object' || !data.progress) throw new Error('File không đúng định dạng');
        if (!confirm('Nhập file này sẽ thay thế toàn bộ tiến độ hiện tại. Tiếp tục?')) return;
        state = normalizeState(data);
        save(); rebuildIndex();
        toast('Đã nhập dữ liệu.');
        render();
      } catch (e) { toast('Lỗi: ' + e.message); }
    };
    reader.readAsText(file);
  }

  // ------------------------------------------------------------------ router + render
  function route() {
    const h = location.hash.replace(/^#\/?/, '') || 'today';
    const [path, qs] = h.split('?');
    return { path, params: new URLSearchParams(qs || '') };
  }

  function updateNav() {
    const { path } = route();
    const c = counts();
    $('#badge-learning').textContent = c.learning || '';
    const active = path === 'known' ? 'learning' : path;
    document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === active));
  }

  function render() {
    ensureDay();
    updateNav();
    const app = $('#view');
    if (session) {
      document.body.classList.add('in-session');
      renderSession(app);
      return;
    }
    document.body.classList.remove('in-session');
    const { path, params } = route();
    switch (path) {
      case 'learning': viewList(app, 'learning'); break;
      case 'known': viewList(app, 'known'); break;
      case 'topics': viewTopics(app); break;
      case 'add': viewAdd(app, params); break;
      case 'settings': viewSettings(app); break;
      default: viewToday(app);
    }
  }

  // ------------------------------------------------------------------ sự kiện
  const actions = {
    'start-daily': () => startDaily(),
    'set-mode': (el) => { state.settings.studyMode = el.dataset.mode; save(); render(); },
    'review-known': () => startSession(shuffle(allWords().filter((w) => statusOf(w) === 'known')).slice(0, 20).map((w) => w.id), 'Ôn từ đã thuộc'),
    'g-choose': (el) => gameChoose(el.dataset.id),
    'g-next': () => gameNext(),
    'g-hint': () => gameHint(),
    'g-giveup': () => gameSubmit(false, { typed: '' }),
    'g-listen': (el) => { speak(el.dataset.text, el.dataset.rate ? Number(el.dataset.rate) : 0.9); const i = $('#spell-input'); if (i) i.focus(); },
    'more-new': () => startSession(newWordsPool().slice(0, 10).map((w) => w.id), 'Học thêm từ mới'),
    'cram-learning': () => startSession(shuffle(allWords().filter((w) => statusOf(w) === 'learning')).map((w) => w.id), 'Luyện từ chưa thuộc'),
    'cram-list': (el) => {
      const kind = el.dataset.kind;
      startSession(shuffle(listWords(kind)).map((w) => w.id), kind === 'learning' ? 'Ôn từ chưa thuộc' : 'Ôn từ đã thuộc');
    },
    'study-topic': (el) => {
      const s = topicStats(el.dataset.id);
      const learning = shuffle(s.words.filter((w) => statusOf(w) === 'learning'));
      const fresh = s.words.filter((w) => statusOf(w) === 'new').slice(0, Math.max(10, state.settings.newPerDay));
      startSession([...learning, ...fresh].map((w) => w.id), 'Chủ đề: ' + TOPIC_BY_ID[el.dataset.id].name);
    },
    'review-topic': (el) => {
      const s = topicStats(el.dataset.id);
      startSession(shuffle(s.words.filter((w) => statusOf(w) !== 'new')).map((w) => w.id), 'Ôn chủ đề: ' + TOPIC_BY_ID[el.dataset.id].name);
    },
    'open-topic': (el) => { openTopic = openTopic === el.dataset.id ? null : el.dataset.id; render(); },
    'flip': () => flip(),
    'answer': (el) => answer(el.dataset.knew === '1'),
    'speak': (el, e) => { e.stopPropagation(); speak(el.dataset.text); },
    'end-session': () => endSession(),
    'retry-missed': (el) => startSession(shuffle(el.dataset.ids.split('\n')), 'Luyện lại từ chưa thuộc', el.dataset.mode),
    'move': (el) => {
      const w = getWord(el.dataset.id);
      setStatus(el.dataset.id, el.dataset.to);
      toast(`"${w.word}" → ${el.dataset.to === 'known' ? 'Đã thuộc' : 'Chưa thuộc'}`);
      render();
    },
    'reset-word': (el) => {
      const w = getWord(el.dataset.id);
      if (!confirm(`Bỏ "${w.word}" khỏi danh sách và đưa về trạng thái chưa học?`)) return;
      delete state.progress[el.dataset.id];
      save(); render();
    },
    'delete-custom': (el) => {
      const w = getWord(el.dataset.id);
      if (!confirm(`Xóa hẳn từ "${w.word}"?`)) return;
      state.custom = state.custom.filter((x) => x.id !== el.dataset.id);
      delete state.progress[el.dataset.id];
      save(); rebuildIndex();
      if (location.hash.includes('edit=')) location.hash = '#/add'; else render();
    },
    'list-level': (el) => { listFilter.learning.level = Number(el.dataset.level); listFilter.learning.limit = LIST_PAGE; render(); },
    'list-more': (el) => { listFilter[el.dataset.kind].limit += LIST_PAGE; renderListBody(el.dataset.kind); },
    'bulk-add': (el, e) => { e.preventDefault(); bulkAdd(); },
    'export': () => exportData(),
    'reset-all': () => {
      if (!confirm('Xóa toàn bộ tiến độ và từ tự thêm? Không thể hoàn tác (nên xuất sao lưu trước).')) return;
      state = defaultState(); save(); rebuildIndex(); render();
      toast('Đã xóa toàn bộ dữ liệu.');
    },
  };

  const view = $('#view');
  view.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const fn = actions[el.dataset.action];
    if (fn) fn(el, e);
  });

  view.addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.input === 'list-q') {
      const f = listFilter[el.dataset.kind];
      f.q = el.value; f.limit = LIST_PAGE;
      renderListBody(el.dataset.kind);
    }
  });

  view.addEventListener('change', (e) => {
    const el = e.target;
    switch (el.dataset.change) {
      case 'list-topic': {
        const f = listFilter[el.dataset.kind];
        f.topic = el.value; f.limit = LIST_PAGE;
        renderListBody(el.dataset.kind);
        break;
      }
      case 'toggle-topic': {
        const set = new Set(state.settings.disabledTopics);
        if (el.checked) set.delete(el.dataset.id); else set.add(el.dataset.id);
        state.settings.disabledTopics = [...set];
        save(); render();
        break;
      }
      case 'setting': {
        const key = el.dataset.key;
        let val = el.type === 'checkbox' ? el.checked : el.value;
        if (key === 'newPerDay') val = Math.max(0, Math.min(100, parseInt(val, 10) || 0));
        state.settings[key] = val;
        save();
        toast('Đã lưu cài đặt.');
        break;
      }
      case 'import':
        if (el.files && el.files[0]) importData(el.files[0]);
        el.value = '';
        break;
    }
  });

  view.addEventListener('submit', (e) => {
    if (e.target.id === 'word-form') { e.preventDefault(); onSubmitWord(e.target); }
    if (e.target.id === 'spell-form') { e.preventDefault(); gameSpellSubmit(); }
  });

  document.addEventListener('keydown', (e) => {
    if (!session) return;
    if (e.target instanceof Element && e.target.closest('input, textarea, select')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === 'Escape') { e.preventDefault(); endSession(); return; }
    if (session.done) { if (k === 'Enter') { e.preventDefault(); endSession(); } return; }
    if (session.mode === 'game') {
      const t = session.tasks[session.pos];
      if (t.type === 'intro' || session.answer) {
        if (k === 'Enter' || k === ' ') { e.preventDefault(); gameNext(); }
      } else if (t.options && /^[1-4]$/.test(k) && t.options[Number(k) - 1]) {
        e.preventDefault(); gameChoose(t.options[Number(k) - 1]);
      }
      if (k === 's' || k === 'S') { e.preventDefault(); speak(getWord(t.id).word); }
      return;
    }
    if (k === ' ' || k === 'Enter' || k === 'ArrowUp' || k === 'ArrowDown') {
      e.preventDefault();
      if (!e.repeat) flip();
    } else if (session.revealed && (k === '1' || k === 'ArrowLeft')) { e.preventDefault(); answer(false); }
    else if (session.revealed && (k === '2' || k === 'ArrowRight')) { e.preventDefault(); answer(true); }
    else if (k === 's' || k === 'S') { e.preventDefault(); speak(getWord(currentId()).word); }
  });

  window.addEventListener('hashchange', () => { if (!session) render(); });
  render();
})();
