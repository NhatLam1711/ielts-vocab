/* IELTS Vocab — Flashcard + ôn tập lặp lại ngắt quãng (spaced repetition)
 *
 * Trạng thái một từ:
 *   new      — chưa học lần nào (chưa có trong state.progress)
 *   learning — "Chưa thuộc": ôn lại mỗi ngày cho tới khi nhớ
 *   known    — "Đã thuộc": vẫn được ôn lại theo khoảng cách tăng dần
 *              (1 → 3 → 7 → 14 → 30 → 60 → 120 ngày). Quên → quay về "Chưa thuộc".
 */
(() => {
  'use strict';

  const STORE_KEY = 'ielts-vocab-v1';
  const INTERVALS = [0, 1, 3, 7, 14, 30, 60, 120]; // số ngày theo "box"
  const REQUEUE_GAP = 5;      // từ trả lời "Chưa thuộc" sẽ hiện lại sau 5 thẻ trong cùng phiên
  const REQUEUE_MAX = 2;      // tối đa 2 lần lặp lại trong một phiên
  const LIST_PAGE = 200;
  const POS_OPTIONS = ['n', 'v', 'adj', 'adv', 'prep', 'phrasal v', 'n. phr', 'v. phr', 'idiom', 'collocation', 'other'];
  const CUSTOM_TOPIC = { id: 'custom', name: 'Từ của tôi', group: 0, skills: 'Tự thêm' };
  const GROUP_INFO = {
    1: { label: 'Nhóm 1 — Ưu tiên cao', chip: 'Học trước', cls: 'g1' },
    2: { label: 'Nhóm 2 — Ưu tiên trung bình', chip: 'Học sau', cls: 'g2' },
    0: { label: 'Từ tự thêm', chip: 'Của bạn', cls: 'g0' },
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
      return raw ? normalizeState(JSON.parse(raw)) : defaultState();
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

  /** Ghi nhận kết quả 1 thẻ. knew = true ("Đã thuộc") / false ("Chưa thuộc"). */
  function grade(w, knew) {
    const t = today();
    const p = state.progress[w.id];
    const isNew = !p;
    const np = p ? { ...p } : { status: 'learning', box: 0, due: t, seen: 0, lapses: 0, added: t };
    np.seen = (np.seen || 0) + 1;
    np.last = t;
    if (knew) {
      if (isNew) {
        // Biết ngay từ lần đầu → đã thuộc, gặp lại sau 3 ngày
        Object.assign(np, { status: 'known', box: 2, due: addDays(t, INTERVALS[2]) });
      } else if (np.status === 'learning') {
        if (np.failedOn === t) {
          // Vừa quên trong hôm nay → nhớ ngắn hạn, mai kiểm tra lại rồi mới tính là thuộc
          np.due = addDays(t, 1);
        } else {
          Object.assign(np, { status: 'known', box: 1, due: addDays(t, INTERVALS[1]) });
        }
      } else if (np.due <= t) {
        // Ôn đúng hạn → giãn khoảng cách
        np.box = Math.min((np.box || 1) + 1, INTERVALS.length - 1);
        np.due = addDays(t, INTERVALS[np.box]);
      } // ôn sớm hơn hạn: giữ nguyên lịch
    } else {
      if (np.status === 'known') np.lapses = (np.lapses || 0) + 1;
      Object.assign(np, { status: 'learning', box: 0, due: addDays(t, 1), failedOn: t });
    }
    state.progress[w.id] = np;
    if (isNew) state.daily.newCount++; else state.daily.reviewCount++;
  }

  function setStatus(id, status) {
    const t = today();
    const p = state.progress[id] || { seen: 0, lapses: 0, added: t };
    if (status === 'known') {
      Object.assign(p, { status: 'known', box: 2, due: addDays(t, INTERVALS[2]) });
      delete p.failedOn;
    } else {
      Object.assign(p, { status: 'learning', box: 0, due: t });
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
    session = { mode, title, pos: 0, unique: ids, startStatus: {}, done: false };
    for (const id of ids) session.startStatus[id] = statusOf(getWord(id));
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
      session.requeued = {};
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

  function flip() {
    if (!session || session.done || session.flipped) return;
    session.flipped = true;
    const card = $('.card');
    if (card) card.classList.add('flipped');
    const actions = $('#session-actions');
    if (actions) actions.innerHTML = answerButtons();
    const w = getWord(currentId());
    if (state.settings.autoSpeak && session.dirs[w.id] === 'vi-en') speak(w.word);
  }

  function answer(knew) {
    if (!session || session.done || !session.flipped) return;
    const id = currentId();
    const w = getWord(id);
    grade(w, knew);
    if (!knew) {
      const c = session.requeued[id] || 0;
      if (c < REQUEUE_MAX) {
        session.requeued[id] = c + 1;
        session.queue.splice(Math.min(session.queue.length, session.pos + 1 + REQUEUE_GAP), 0, id);
      }
    }
    bumpStreak();
    save();
    session.pos++;
    session.flipped = false;
    if (session.pos >= session.queue.length) session.done = true;
    render();
  }

  function endSession() {
    session = null;
    render();
  }

  function cardFaces(w, dir) {
    const topic = TOPIC_BY_ID[w.topic];
    const st = session.startStatus[w.id] || 'new';
    const tagText = { new: 'Từ mới', learning: 'Chưa thuộc', known: 'Ôn tập' }[st];
    const tag = `<span class="tag ${st}">${tagText}</span>`;
    const speakBtn = `<button class="icon-btn speak" data-action="speak" data-text="${esc(w.word)}" title="Phát âm (phím S)">🔊</button>`;
    const wordBlock = `<div class="c-word">${esc(w.word)}</div>
      <div class="c-meta">${w.pos ? `<span class="pos">${esc(w.pos)}</span>` : ''}${w.ipa ? `<span class="ipa">/${esc(w.ipa)}/</span>` : ''}</div>`;
    const meaning = `<div class="c-meaning">${esc(w.meaning)}</div>`;
    const extra = `${w.definition ? `<div class="c-def">${esc(w.definition)}</div>` : ''}
      ${w.example ? `<div class="c-example">“${highlight(w.example, w.word)}”</div>` : ''}
      <div class="c-topic">Chủ đề: ${esc(topic ? topic.name : '')}</div>`;
    if (dir === 'vi-en') {
      return { front: tag + meaning + `<div class="c-topic">Từ tiếng Anh là gì?</div>`, back: tag + speakBtn + meaning + '<hr>' + wordBlock + extra };
    }
    return { front: tag + speakBtn + wordBlock, back: tag + speakBtn + wordBlock + '<hr>' + meaning + extra };
  }

  function answerButtons() {
    return `<div class="answer-row">
      <button class="btn btn-red" data-action="answer" data-knew="0">Chưa thuộc <small><kbd>1</kbd> hoặc <kbd>←</kbd></small></button>
      <button class="btn btn-green" data-action="answer" data-knew="1">Đã thuộc <small><kbd>2</kbd> hoặc <kbd>→</kbd></small></button>
    </div>`;
  }

  function sessionTop(done, total) {
    const pct = total ? Math.round((done / total) * 100) : 0;
    return `<div class="session-top">
        <button class="icon-btn" data-action="end-session" title="Thoát (Esc)">✕</button>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <span class="session-count">${Math.min(done + 1, total)}/${total}</span>
      </div>
      <div class="session-title">${esc(session.title)}</div>`;
  }

  function renderSession(app) {
    if (session.done) { renderSummary(app); return; }
    if (session.mode === 'game') { renderGame(app); return; }
    const id = currentId();
    const w = getWord(id);
    const dir = session.dirs[id];
    const f = cardFaces(w, dir);
    const pct = Math.round((session.pos / session.queue.length) * 100);
    app.innerHTML = `<div class="session">
      <div class="session-top">
        <button class="icon-btn" data-action="end-session" title="Thoát (Esc)">✕</button>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <span class="session-count">${session.pos + 1}/${session.queue.length}</span>
      </div>
      <div class="session-title">${esc(session.title)}</div>
      <div class="card-wrap">
        <div class="card" data-action="flip">
          <div class="face front">${f.front}</div>
          <div class="face back">${f.back}</div>
        </div>
      </div>
      <div id="session-actions">
        <div class="flip-row"><button class="btn btn-primary" data-action="flip">Lật thẻ <small><kbd>Space</kbd></small></button></div>
        <div class="hint">Hãy tự nhớ nghĩa trước khi lật thẻ.</div>
      </div>
    </div>`;
    if (state.settings.autoSpeak && dir === 'en-vi') speak(w.word);
  }

  function renderSummary(app) {
    let known = 0, learning = 0, fresh = 0;
    const missed = [];
    for (const id of session.unique) {
      const st = state.progress[id]?.status;
      if (st === 'known') known++; else { learning++; missed.push(id); }
      if (session.startStatus[id] === 'new') fresh++;
    }
    app.innerHTML = `<div class="session"><div class="panel summary">
      <div class="big">🎉</div>
      <h2>Hoàn thành phiên học!</h2>
      <p class="muted">${session.unique.length} từ · ${fresh} từ mới · chuỗi ${currentStreak()} ngày liên tiếp</p>
      <div class="summary-grid">
        <div class="stat green"><div class="v">${known}</div><div class="l">Đã thuộc</div></div>
        <div class="stat red"><div class="v">${learning}</div><div class="l">Chưa thuộc — sẽ ôn lại ngày mai</div></div>
      </div>
      <div class="btn-row" style="justify-content:center">
        ${missed.length ? `<button class="btn" data-action="retry-missed" data-mode="${session.mode}" data-ids="${esc(missed.join('\n'))}">Luyện lại ${missed.length} từ chưa thuộc</button>` : ''}
        <button class="btn btn-primary" data-action="end-session">Về trang chính</button>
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
  function viewToday(app) {
    const t = today();
    const c = counts();
    const due = dueWords();
    const dueLearning = due.filter((w) => state.progress[w.id].status === 'learning').length;
    const dueKnown = due.length - dueLearning;
    const pool = newWordsPool();
    const newLeft = Math.min(Math.max(0, state.settings.newPerDay - state.daily.newCount), pool.length);
    const total = due.length + newLeft;
    const tomorrow = addDays(t, 1);
    const dueTomorrow = allWords().filter((w) => { const p = state.progress[w.id]; return p && p.due > t && p.due <= tomorrow; }).length;
    const builtinKnown = BUILTIN.filter((w) => state.progress[w.id]?.status === 'known').length;
    const builtinLearning = BUILTIN.filter((w) => state.progress[w.id]?.status === 'learning').length;
    const kPct = (builtinKnown / BUILTIN.length) * 100;
    const lPct = (builtinLearning / BUILTIN.length) * 100;
    const nextTopic = pool[0] ? TOPIC_BY_ID[pool[0].topic] : null;

    const hero = total > 0
      ? `<div><h1>Hôm nay bạn có ${total} từ</h1>
           <p>${dueLearning} từ chưa thuộc · ${dueKnown} từ cần ôn · ${newLeft} từ mới</p>
           <div class="hero-meta">
             ${nextTopic && newLeft ? `<span>Từ mới thuộc chủ đề: ${esc(nextTopic.name)}</span>` : ''}
             <span>Game: ~${total * gameStages().length + newLeft} câu · khoảng ${Math.max(1, Math.round((total * gameStages().length + newLeft) * 7 / 60))} phút</span>
           </div></div>
         <div class="hero-actions">
           <button class="btn btn-lg" data-action="start-daily" data-mode="game">🎮 Học bằng game</button>
           <button class="btn btn-lg btn-outline-light" data-action="start-daily" data-mode="flash">🃏 Lật thẻ nhanh</button>
         </div>`
      : `<div><h1>Bạn đã hoàn thành bài hôm nay 🎉</h1>
           <p>${dueTomorrow} từ sẽ cần ôn vào ngày mai. Muốn học thêm?</p></div>
         <div class="btn-row">
           ${pool.length ? `<button class="btn" data-action="more-new">Học thêm 10 từ mới</button>` : ''}
           ${c.learning ? `<button class="btn" data-action="cram-learning">Luyện từ chưa thuộc</button>` : ''}
         </div>`;

    app.innerHTML = `
      <div class="hero">${hero}</div>
      <div class="stats">
        <div class="stat amber"><div class="v">🔥 ${currentStreak()}</div><div class="l">Ngày học liên tiếp</div></div>
        <div class="stat"><div class="v">${state.daily.newCount}<span class="muted small">/${state.settings.newPerDay}</span></div><div class="l">Từ mới hôm nay</div></div>
        <a class="stat red" href="#/learning"><div class="v">${c.learning}</div><div class="l">Chưa thuộc</div></a>
        <a class="stat green" href="#/known"><div class="v">${c.known}</div><div class="l">Đã thuộc</div></a>
      </div>
      <div class="panel">
        <h2>Tiến độ bộ từ IELTS (${BUILTIN.length} từ)</h2>
        <div class="bar" style="height:12px"><i class="k" style="width:${kPct}%"></i><i class="l" style="width:${lPct}%"></i></div>
        <p class="small muted" style="margin:8px 0 0">
          <b style="color:var(--green)">${builtinKnown}</b> đã thuộc ·
          <b style="color:var(--amber)">${builtinLearning}</b> chưa thuộc ·
          ${BUILTIN.length - builtinKnown - builtinLearning} chưa học.
          ${pool.length && state.settings.newPerDay ? `Với ${state.settings.newPerDay} từ/ngày, bạn học hết phần còn lại sau khoảng <b>${Math.ceil(pool.length / state.settings.newPerDay)} ngày</b>.` : ''}
        </p>
      </div>
      <div class="panel">
        <h2>Cách học hiệu quả</h2>
        <ul class="small muted" style="margin:0;padding-left:18px">
          <li><b>Học bằng game</b>: mỗi từ gặp 3–4 lần (trắc nghiệm → đọc định nghĩa tiếng Anh → nghe rồi viết → viết lại từ). Đúng hết các lần mới tính là <b>Đã thuộc</b>.</li>
          <li><b>Lật thẻ</b>: nhìn thẻ → <b>tự nói nghĩa (hoặc đọc to từ)</b> → rồi mới lật. Hợp để ôn nhanh.</li>
          <li>Chỉ bấm <b>Đã thuộc</b> khi nhớ ra ngay, không phải đoán.</li>
          <li>Từ <b>Chưa thuộc</b> được ôn lại mỗi ngày. Từ <b>Đã thuộc</b> vẫn được ôn lại sau 1 → 3 → 7 → 14 → 30 → 60 ngày để nhớ lâu.</li>
          <li>Học đều mỗi ngày hiệu quả hơn học dồn: hãy ôn hết số thẻ cần ôn trước khi học thêm từ mới.</li>
        </ul>
      </div>`;
  }

  // ------------------------------------------------------------------ view: danh sách Chưa thuộc / Đã thuộc
  const listFilter = { learning: { q: '', topic: '', limit: LIST_PAGE }, known: { q: '', topic: '', limit: LIST_PAGE } };

  function listWords(kind) {
    const f = listFilter[kind];
    const q = norm(f.q);
    return allWords()
      .filter((w) => statusOf(w) === kind)
      .filter((w) => !f.topic || w.topic === f.topic)
      .filter((w) => !q || norm(w.word).includes(q) || norm(w.meaning).includes(q))
      .sort((a, b) => (state.progress[a.id].due || '').localeCompare(state.progress[b.id].due || '') || a.word.localeCompare(b.word));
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
    const isLearning = kind === 'learning';
    const used = new Set(allWords().filter((w) => statusOf(w) === kind).map((w) => w.topic));
    app.innerHTML = `
      <div class="page-head">
        <h1>${isLearning ? '📕 Từ chưa thuộc' : '✅ Từ đã thuộc'}</h1>
        <p>${isLearning
          ? 'Những từ bạn chưa nhớ. Chúng xuất hiện mỗi ngày trong bài học cho tới khi bạn bấm "Đã thuộc".'
          : 'Những từ bạn đã nhớ. App vẫn nhắc ôn lại theo khoảng cách tăng dần, quên sẽ quay về mục Chưa thuộc.'}</p>
      </div>
      <div class="toolbar">
        <input class="input search" data-input="list-q" data-kind="${kind}" placeholder="Tìm từ hoặc nghĩa..." value="${esc(f.q)}">
        <select class="input" data-change="list-topic" data-kind="${kind}">${topicOptions(f.topic, { includeAll: true, onlyUsed: used })}</select>
        <button class="btn btn-primary" data-action="cram-list" data-kind="${kind}">▶ Ôn các từ này</button>
      </div>
      <div id="list-body"></div>`;
    renderListBody(kind);
  }

  function renderListBody(kind) {
    const body = $('#list-body');
    if (!body) return;
    const f = listFilter[kind];
    const words = listWords(kind);
    if (!words.length) {
      const anyAtAll = allWords().some((w) => statusOf(w) === kind);
      body.innerHTML = `<div class="empty">${anyAtAll ? 'Không tìm thấy từ phù hợp.' : (kind === 'learning'
        ? 'Chưa có từ nào. Hãy bắt đầu bài học hôm nay hoặc thêm từ của bạn.'
        : 'Chưa có từ nào. Bấm "Đã thuộc" trong lúc học để đưa từ vào đây.')}</div>`;
      return;
    }
    const shown = words.slice(0, f.limit);
    body.innerHTML = `<p class="small muted" style="margin:0 0 8px">${words.length} từ</p>
      <div class="list">${shown.map((w) => listRow(w, kind)).join('')}</div>
      ${words.length > shown.length ? `<div class="more"><button class="btn" data-action="list-more" data-kind="${kind}">Xem thêm (${words.length - shown.length})</button></div>` : ''}`;
  }

  function listRow(w, kind) {
    const p = state.progress[w.id];
    const topic = TOPIC_BY_ID[w.topic];
    const isCustom = !!w.custom;
    return `<div class="row">
      <div class="row-main">
        <div class="row-word">
          <b>${esc(w.word)}</b>
          ${w.pos ? `<span class="pos">${esc(w.pos)}</span>` : ''}
          ${w.ipa ? `<span class="ipa">/${esc(w.ipa)}/</span>` : ''}
          <button class="icon-btn" data-action="speak" data-text="${esc(w.word)}" title="Phát âm">🔊</button>
        </div>
        <div class="row-mean">${esc(w.meaning)}</div>
        ${w.example ? `<div class="row-ex">“${highlight(w.example, w.word)}”</div>` : ''}
        <div class="row-sub">${esc(topic ? topic.name : '')} · ${dueLabel(p.due)}${p.lapses ? ` · đã quên ${p.lapses} lần` : ''}</div>
      </div>
      <div class="row-actions">
        ${kind === 'learning'
          ? `<button class="btn btn-sm" data-action="move" data-id="${esc(w.id)}" data-to="known">→ Đã thuộc</button>`
          : `<button class="btn btn-sm" data-action="move" data-id="${esc(w.id)}" data-to="learning">→ Chưa thuộc</button>`}
        ${isCustom
          ? `<a class="btn btn-sm btn-ghost" href="#/add?edit=${encodeURIComponent(w.id)}" title="Sửa">✏️</a>
             <button class="btn btn-sm btn-ghost" data-action="delete-custom" data-id="${esc(w.id)}" title="Xóa">🗑️</button>`
          : `<button class="btn btn-sm btn-ghost" data-action="reset-word" data-id="${esc(w.id)}" title="Bỏ khỏi danh sách (về trạng thái chưa học)">↺</button>`}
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
    const groups = [1, 2];
    const customStats = topicStats('custom');
    let html = `<div class="page-head"><h1>🗂️ Chủ đề</h1>
      <p>Từ mới mỗi ngày được lấy lần lượt theo thứ tự ưu tiên: hết Nhóm 1 mới sang Nhóm 2. Bỏ chọn "Học mỗi ngày" để tạm bỏ qua một chủ đề.</p></div>`;
    for (const g of groups) {
      const info = GROUP_INFO[g];
      html += `<div class="group-head"><h2>${info.label}</h2><span class="chip ${info.cls}">${info.chip}</span></div><div class="topic-grid">`;
      for (const t of TOPICS.filter((x) => x.group === g)) html += topicCard(t, topicStats(t.id), off.has(t.id));
      html += `</div>`;
    }
    if (customStats.total) {
      html += `<div class="group-head"><h2>${GROUP_INFO[0].label}</h2><span class="chip g0">${GROUP_INFO[0].chip}</span></div>
        <div class="topic-grid">${topicCard(CUSTOM_TOPIC, customStats, false, true)}</div>`;
    }
    app.innerHTML = html;
  }

  function topicCard(t, s, isOff, isCustom = false) {
    const kPct = s.total ? (s.known / s.total) * 100 : 0;
    const lPct = s.total ? (s.learning / s.total) * 100 : 0;
    const isOpen = openTopic === t.id;
    return `<div class="topic ${isOff ? 'off' : ''}">
      <div class="topic-top">
        <div><h3>${esc(t.name)}</h3><div class="skills">${esc(t.skills)}</div></div>
        ${isCustom ? '' : `<label class="switch"><input type="checkbox" data-change="toggle-topic" data-id="${esc(t.id)}" ${isOff ? '' : 'checked'}> Học mỗi ngày</label>`}
      </div>
      <div class="counts"><span><b>${s.total}</b> từ</span><span style="color:var(--green)"><b>${s.known}</b> đã thuộc</span><span style="color:var(--amber)"><b>${s.learning}</b> chưa thuộc</span><span><b>${s.fresh}</b> mới</span></div>
      <div class="bar"><i class="k" style="width:${kPct}%"></i><i class="l" style="width:${lPct}%"></i></div>
      <div class="actions">
        <button class="btn btn-sm btn-primary" data-action="study-topic" data-id="${esc(t.id)}" ${s.fresh + s.learning ? '' : 'disabled'}>▶ Học chủ đề</button>
        <button class="btn btn-sm" data-action="review-topic" data-id="${esc(t.id)}" ${s.known + s.learning ? '' : 'disabled'}>Ôn lại</button>
        <button class="btn btn-sm btn-ghost" data-action="open-topic" data-id="${esc(t.id)}">${isOpen ? 'Ẩn danh sách ▲' : 'Xem từ ▼'}</button>
      </div>
      ${isOpen ? `<div class="topic-words">${s.words.map((w) => {
        const st = statusOf(w);
        return `<div class="tw"><span class="dot ${st}" title="${{ new: 'Chưa học', learning: 'Chưa thuộc', known: 'Đã thuộc' }[st]}"></span>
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
      <div class="page-head"><h1>${editing ? '✏️ Sửa từ' : '➕ Thêm từ vựng của bạn'}</h1>
        <p>Từ mới thêm vào sẽ nằm trong mục <b>Chưa thuộc</b> và xuất hiện ngay trong bài học hôm nay.</p></div>
      <form class="panel" id="word-form" autocomplete="off">
        <input type="hidden" name="editId" value="${esc(editing ? editing.id : '')}">
        <div class="form-grid">
          <div class="field"><label>Từ / cụm từ tiếng Anh <span class="req">*</span></label>
            <input class="input" name="word" required value="${esc(w.word)}" placeholder="vd: sustainable"></div>
          <div class="field"><label>Nghĩa tiếng Việt <span class="req">*</span></label>
            <input class="input" name="meaning" required value="${esc(w.meaning)}" placeholder="vd: bền vững"></div>
          <div class="field"><label>Từ loại</label>
            <select class="input" name="pos"><option value="">—</option>${POS_OPTIONS.map((p) => `<option ${p === w.pos ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
          <div class="field"><label>Phiên âm (không bắt buộc)</label>
            <input class="input" name="ipa" value="${esc(w.ipa)}" placeholder="vd: səˈsteɪ.nə.bəl"></div>
          <div class="field full"><label>Câu ví dụ (nên có — dùng cho bài điền từ trong game)</label>
            <input class="input" name="example" value="${esc(w.example)}" placeholder="vd: We need more sustainable energy sources."></div>
          <div class="field full"><label>Định nghĩa tiếng Anh (nên có — dùng cho bài "đọc định nghĩa chọn từ")</label>
            <input class="input" name="definition" value="${esc(w.definition || '')}" placeholder="vd: able to continue for a long time without harming the environment"></div>
          <div class="field"><label>Chủ đề</label>
            <select class="input" name="topic">${topicOptions(w.topic)}</select></div>
        </div>
        <div class="btn-row" style="margin-top:16px">
          <button class="btn btn-primary" type="submit">${editing ? 'Lưu thay đổi' : 'Thêm từ'}</button>
          ${editing ? `<a class="btn" href="#/add">Hủy</a>` : ''}
        </div>
      </form>

      ${editing ? '' : `<div class="panel">
        <h2>Thêm nhiều từ cùng lúc</h2>
        <p class="small muted" style="margin-top:0">Mỗi dòng một từ, ngăn cách bằng dấu <b>|</b>. Các dạng được hỗ trợ:<br>
          <code>từ | nghĩa</code> &nbsp;·&nbsp; <code>từ | từ loại | nghĩa</code> &nbsp;·&nbsp; <code>từ | từ loại | phiên âm | nghĩa</code></p>
        <textarea class="input" id="bulk-text" style="width:100%" placeholder="sustainable | adj | bền vững&#10;deforestation | n | nạn phá rừng&#10;carbon footprint | lượng khí thải carbon"></textarea>
        <div class="btn-row" style="margin-top:10px">
          <select class="input" id="bulk-topic">${topicOptions('custom')}</select>
          <button class="btn btn-primary" data-action="bulk-add">Thêm tất cả</button>
        </div>
      </div>`}

      <div class="panel">
        <h2>Từ bạn đã thêm (${customs.length})</h2>
        ${customs.length ? `<div class="list">${customs.map((cw) => {
          const st = statusOf(cw);
          return `<div class="row"><div class="row-main">
              <div class="row-word"><b>${esc(cw.word)}</b>${cw.pos ? `<span class="pos">${esc(cw.pos)}</span>` : ''}${cw.ipa ? `<span class="ipa">/${esc(cw.ipa)}/</span>` : ''}</div>
              <div class="row-mean">${esc(cw.meaning)}</div>
              <div class="row-sub">${esc(TOPIC_BY_ID[cw.topic]?.name || '')} · ${st === 'known' ? 'Đã thuộc' : 'Chưa thuộc'}</div>
            </div>
            <div class="row-actions">
              <a class="btn btn-sm btn-ghost" href="#/add?edit=${encodeURIComponent(cw.id)}">✏️ Sửa</a>
              <button class="btn btn-sm btn-ghost btn-danger-text" data-action="delete-custom" data-id="${esc(cw.id)}">🗑️ Xóa</button>
            </div></div>`;
        }).join('')}</div>` : `<div class="empty">Chưa có từ nào. Gợi ý: thêm các từ bạn gặp khi luyện đề Reading/Listening.</div>`}
      </div>`;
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
    state.progress[id] = { status: 'learning', box: 0, due: t, seen: 0, lapses: 0, added: t };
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
      toast('Đã lưu thay đổi.');
      location.hash = '#/add';
      return;
    }
    const dup = findDuplicate(data.word);
    if (dup && !confirm(`"${dup.word}" đã có trong bộ từ (nghĩa: ${dup.meaning}). Vẫn thêm?`)) return;
    addCustomWord(data);
    save(); rebuildIndex();
    toast(`Đã thêm "${data.word.trim()}" vào mục Chưa thuộc.`);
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
    toast(`Đã thêm ${added} từ${skipped ? `, bỏ qua ${skipped} từ trùng` : ''}${bad ? `, ${bad} dòng sai định dạng` : ''}.`);
    render();
  }

  // ------------------------------------------------------------------ view: Cài đặt
  function viewSettings(app) {
    const s = state.settings;
    app.innerHTML = `
      <div class="page-head"><h1>⚙️ Cài đặt</h1></div>
      <div class="panel">
        <div class="setting"><div><div class="t">Số từ mới mỗi ngày</div><div class="d">Gợi ý cho mục tiêu 7.0: 15–20 từ/ngày. Mỗi từ mới sẽ kéo theo vài lượt ôn ở các ngày sau.</div></div>
          <input class="input" type="number" min="0" max="100" style="width:90px" data-change="setting" data-key="newPerDay" value="${s.newPerDay}"></div>
        <div class="setting"><div><div class="t">Cách học mặc định</div><div class="d">Dùng khi ôn danh sách, ôn chủ đề. Ở trang Hôm nay bạn luôn chọn được cả hai.</div></div>
          <select class="input" data-change="setting" data-key="studyMode">
            <option value="game" ${s.studyMode === 'game' ? 'selected' : ''}>🎮 Game (nhiều dạng bài / từ)</option>
            <option value="flash" ${s.studyMode === 'flash' ? 'selected' : ''}>🃏 Lật thẻ</option>
          </select></div>
        <div class="setting"><div><div class="t">Dạng bài "Nghe rồi viết"</div><div class="d">Thêm lượt nghe phát âm rồi gõ lại từ (luyện Listening). Bật thì mỗi từ có 4 lượt, tắt thì 3 lượt.</div></div>
          <input type="checkbox" data-change="setting" data-key="gameListen" ${s.gameListen ? 'checked' : ''}></div>
        <div class="setting"><div><div class="t">Chiều thẻ / câu trắc nghiệm</div><div class="d">Anh → Việt giúp đọc hiểu. Việt → Anh giúp dùng từ khi Speaking/Writing.</div></div>
          <select class="input" data-change="setting" data-key="direction">
            <option value="en-vi" ${s.direction === 'en-vi' ? 'selected' : ''}>Anh → Việt</option>
            <option value="vi-en" ${s.direction === 'vi-en' ? 'selected' : ''}>Việt → Anh</option>
            <option value="mixed" ${s.direction === 'mixed' ? 'selected' : ''}>Trộn ngẫu nhiên</option>
          </select></div>
        <div class="setting"><div><div class="t">Tự động phát âm</div><div class="d">Đọc từ tiếng Anh khi thẻ hiện ra.</div></div>
          <input type="checkbox" data-change="setting" data-key="autoSpeak" ${s.autoSpeak ? 'checked' : ''}></div>
        <div class="setting"><div><div class="t">Giọng đọc</div><div class="d">IELTS dùng nhiều giọng Anh (UK, Úc...), nên luyện nghe cả hai.</div></div>
          <select class="input" data-change="setting" data-key="accent">
            <option value="en-GB" ${s.accent === 'en-GB' ? 'selected' : ''}>Anh – Anh (UK)</option>
            <option value="en-US" ${s.accent === 'en-US' ? 'selected' : ''}>Anh – Mỹ (US)</option>
            <option value="en-AU" ${s.accent === 'en-AU' ? 'selected' : ''}>Anh – Úc (AU)</option>
          </select></div>
      </div>
      <div class="panel">
        <h2>Sao lưu dữ liệu</h2>
        <p class="small muted" style="margin-top:0">Tiến độ được lưu trong trình duyệt này. Nên xuất file sao lưu định kỳ (hoặc để chuyển sang máy khác).</p>
        <div class="btn-row">
          <button class="btn" data-action="export">⬇️ Xuất file sao lưu</button>
          <label class="btn">⬆️ Nhập file sao lưu<input type="file" accept="application/json,.json" data-change="import" hidden></label>
          <button class="btn btn-danger-text" data-action="reset-all">Xóa toàn bộ tiến độ</button>
        </div>
      </div>
      <p class="small muted">Bộ từ gốc: ${BUILTIN.length} từ thuộc ${TOPICS.length} chủ đề (Nhóm 1 + Nhóm 2). Phím tắt khi học: <kbd>Space</kbd> lật thẻ · <kbd>1</kbd>/<kbd>←</kbd> chưa thuộc · <kbd>2</kbd>/<kbd>→</kbd> đã thuộc · <kbd>S</kbd> phát âm · <kbd>Esc</kbd> thoát.</p>`;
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
    $('#badge-known').textContent = c.known || '';
    document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === path));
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
    'start-daily': (el) => startDaily(el.dataset.mode),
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
    'flip': () => (session && session.flipped ? null : flip()),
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
    if (k === ' ' || k === 'Enter') {
      e.preventDefault();
      if (!session.flipped) flip();
    } else if (session.flipped && (k === '1' || k === 'ArrowLeft')) { e.preventDefault(); answer(false); }
    else if (session.flipped && (k === '2' || k === 'ArrowRight')) { e.preventDefault(); answer(true); }
    else if (k === 's' || k === 'S') { e.preventDefault(); speak(getWord(currentId()).word); }
  });

  window.addEventListener('hashchange', () => { if (!session) render(); });
  render();
})();
