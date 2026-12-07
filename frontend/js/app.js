(() => {
  'use strict';

  // ============================================================
  //  設定・状態
  // ============================================================
  const API = ((window.APP_CONFIG && window.APP_CONFIG.API_BASE) || '').replace(/\/+$/, '');
  const $app = document.getElementById('app');
  const $top = document.getElementById('topbar');

  const LS = {
    get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* noop */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* noop */ } },
  };

  const LANG_COLOR = { en: '#2f6fed', ne: '#c8102e', ko: '#138a72', zh: '#d24a1f' };

  const KIND_LABEL = { translation: '翻訳', user_word: 'みんなの単語', common_word: '一般単語', explanation: '解説', practice: '練習' };

  const EXPLAIN_PRESETS = {
    _common: ['あいさつと自己紹介', '基本の語順', '疑問文の作り方', '否定文の作り方', '過去の表現', '未来の表現', '数字と数え方', 'お願い・依頼の表現', '買い物で使う表現', '道をたずねる表現', '発音の基本'],
    en: ['冠詞 a / an / the', '三単現の s', '現在完了形', '前置詞 in / on / at', 'can / will / should', '比較級と最上級'],
    ne: ['デーヴァナーガリー文字の読み方', '後置詞 मा / लाई / को', '敬語 तपाईं と तिमी', '動詞 हो と छ の違い', '「〜したい」の表現'],
    ko: ['ハングルの仕組み', 'パッチムと連音化', '助詞 은/는 と 이/가', '해요体と합니다体', '漢数詞と固有数詞'],
    zh: ['声調（四声）', '量詞', '了 の使い方', '是〜的 構文', '吗 と 呢 の疑問文'],
  };

  const actions = {}; // data-action ハンドラ

  const state = {
    languages: [],
    isAdmin: false,
    token: LS.get('kn_admin_token'),
    clientId: getClientId(),
    favorites: new Map(), // key -> favorite row
    favLang: null,
    announcements: [],
    prefill: null,
  };

  function getClientId() {
    let id = LS.get('kn_client_id');
    if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id)) {
      id = (crypto.randomUUID ? crypto.randomUUID() : 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
      LS.set('kn_client_id', id);
    }
    return id;
  }

  // ============================================================
  //  ユーティリティ
  // ============================================================
  const h = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = (s) => { const d = new Date(s); return isNaN(d) ? '' : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  let toastTimer;
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  const loadingHtml = (msg = '読み込み中…') => `<div class="loading"><div class="spinner"></div>${h(msg)}</div>`;
  const errorHtml = (msg) => `<div class="error">⚠️ ${h(msg)}</div>`;

  async function api(path, { method = 'GET', body } = {}) {
    if (!API || API.includes('your-backend')) throw new Error('js/config.js の API_BASE を設定してください');
    const headers = { 'X-Client-Id': state.clientId };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    let res;
    try {
      res = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch {
      throw new Error('サーバーに接続できませんでした');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && state.token && path.startsWith('/api/admin')) {
        logoutAdmin(true);
      }
      const err = new Error(data.error || `エラーが発生しました (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ボタンにひもづくデータを登録（data属性にJSONを入れないため）
  let registry = [];
  const reg = (obj) => { registry.push(obj); return registry.length - 1; };

  const favKey = (lang, source, target) => `${lang}|${source || ''}|${target || ''}`;

  function favBtn(item) {
    const key = favKey(item.lang, item.source_text, item.target_text);
    const on = state.favorites.has(key);
    return `<button class="icon-btn fav ${on ? 'on' : ''}" data-fav="${reg(item)}" data-favkey="${h(key)}" title="お気に入り（メモ）に登録" aria-label="お気に入り">${on ? '★' : '☆'}</button>`;
  }
  function speakBtn(text, lang) {
    if (!text) return '';
    return `<button class="icon-btn" data-speak="${reg({ text, lang })}" title="読み上げ" aria-label="読み上げ">🔊</button>`;
  }
  function copyBtn(text) {
    return `<button class="icon-btn" data-copy="${reg({ text })}" title="コピー" aria-label="コピー">📋</button>`;
  }

  function getLang(code) { return state.languages.find(l => l.code === code); }

  function setAccent(code) {
    document.documentElement.style.setProperty('--accent', LANG_COLOR[code] || '#2f6fed');
  }

  // ============================================================
  //  音声読み上げ
  // ============================================================
  const RATES = [['ゆっくり', 0.6], ['ふつう', 0.9], ['はやい', 1.15]];
  function getRate() { const r = parseFloat(LS.get('kn_rate', '0.9')); return Number.isFinite(r) ? r : 0.9; }

  // text は文字列または文字列の配列（配列なら順番に読み上げ）
  function speak(text, code) {
    const synth = window.speechSynthesis;
    if (!synth) { toast('この端末は読み上げに対応していません'); return; }
    const l = getLang(code);
    const target = (l && l.speech_lang) || 'en-US';
    const voices = synth.getVoices();
    const norm = s => s.replace('_', '-').toLowerCase();
    let v = voices.find(x => norm(x.lang) === target.toLowerCase()) || voices.find(x => norm(x.lang).startsWith(target.slice(0, 2).toLowerCase()));
    if (!v && code === 'ne') {
      v = voices.find(x => norm(x.lang).startsWith('hi'));
      if (v) toast('ネパール語の音声がないため、ヒンディー語の音声で代用しています');
      else toast('この端末にはネパール語の読み上げ音声がありません');
    }
    synth.cancel();
    const texts = (Array.isArray(text) ? text : [text]).filter(Boolean);
    for (const t of texts) {
      const u = new SpeechSynthesisUtterance(t);
      if (v) { u.voice = v; u.lang = v.lang; } else { u.lang = target; }
      u.rate = getRate();
      synth.speak(u);
    }
  }
  if (window.speechSynthesis) window.speechSynthesis.getVoices();

  function rateControlHtml() {
    const cur = getRate();
    return `<div class="rate-ctl"><span class="tiny muted">🔊 読み上げ速度</span>
      ${RATES.map(([l, r]) => `<button class="chip sm ${Math.abs(cur - r) < 0.01 ? 'on' : ''}" data-action="rate" data-rate="${r}">${l}</button>`).join('')}
      <button class="chip sm" data-action="stop-speak" title="読み上げを止める">⏹</button></div>`;
  }
  actions.rate = (t) => {
    LS.set('kn_rate', t.dataset.rate);
    document.querySelectorAll('[data-action="rate"]').forEach(b => b.classList.toggle('on', b.dataset.rate === t.dataset.rate));
    toast(`読み上げ速度：${t.textContent}`);
  };
  actions['stop-speak'] = () => { if (window.speechSynthesis) window.speechSynthesis.cancel(); };

  // ============================================================
  //  お気に入り
  // ============================================================
  async function loadFavorites(lang) {
    try {
      const { items } = await api(`/api/favorites${lang ? `?lang=${encodeURIComponent(lang)}` : ''}`);
      state.favorites = new Map(items.map(f => [favKey(f.lang, f.source_text, f.target_text), f]));
      state.favLang = lang || '*';
      return items;
    } catch (e) {
      state.favorites = new Map();
      return [];
    }
  }

  async function toggleFav(item, btn) {
    const key = favKey(item.lang, item.source_text, item.target_text);
    const existing = state.favorites.get(key);
    btn.disabled = true;
    try {
      if (existing) {
        await api(`/api/favorites/${existing.id}`, { method: 'DELETE' });
        state.favorites.delete(key);
        toast('メモから外しました');
      } else {
        const row = await api('/api/favorites', { method: 'POST', body: item });
        state.favorites.set(key, row);
        toast('⭐ メモに登録しました');
      }
      const on = state.favorites.has(key);
      document.querySelectorAll(`[data-favkey="${CSS.escape(key)}"]`).forEach(b => {
        b.classList.toggle('on', on);
        b.textContent = on ? '★' : '☆';
      });
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
    }
  }

  // ============================================================
  //  共通のクリック処理
  // ============================================================

  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-fav],[data-speak],[data-copy],[data-action]');
    if (!t) return;
    if (t.dataset.fav !== undefined) return toggleFav(registry[+t.dataset.fav], t);
    if (t.dataset.speak !== undefined) { const o = registry[+t.dataset.speak]; return speak(o.text, o.lang); }
    if (t.dataset.copy !== undefined) {
      const o = registry[+t.dataset.copy];
      try { await navigator.clipboard.writeText(o.text); toast('コピーしました'); } catch { toast('コピーできませんでした'); }
      return;
    }
    const fn = actions[t.dataset.action];
    if (fn) { e.preventDefault(); fn(t, e); }
  });

  // ============================================================
  //  トップバー
  // ============================================================
  function setTop({ title = 'ことばノート', sub = '', back = null, lang = null } = {}) {
    const unread = unreadCount();
    $top.innerHTML = `
      <div class="topbar-inner">
        ${back !== null ? `<button class="back" data-action="back" data-href="${h(back)}" aria-label="戻る">←</button>` : ''}
        <div class="title">${h(title)}${sub ? `<small>${h(sub)}</small>` : ''}</div>
        ${state.isAdmin ? `<button class="badge-admin" data-action="go" data-href="#/admin">管理者</button>` : ''}
        <a class="bell" href="#/news" title="お知らせ" aria-label="お知らせ">🔔${unread ? `<span class="dot">${unread}</span>` : ''}</a>
        <a class="help" href="guide.pdf" target="_blank" rel="noopener" title="使い方（PDF）" aria-label="使い方">？</a>
      </div>`;
    if (lang) setAccent(lang); else setAccent(null);
  }
  actions.back = (t) => { location.hash = t.dataset.href; };
  actions.go = (t) => { location.hash = t.dataset.href; };

  function unreadCount() {
    const seen = +LS.get('kn_seen_news', 0);
    return state.announcements.filter(a => a.id > seen).length;
  }

  // ============================================================
  //  ルーター
  // ============================================================
  async function route() {
    registry = [];
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    window.scrollTo(0, 0);
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    try {
      if (parts[0] === 'admin') return await renderAdmin(parts[1] || 'news');
      if (parts[0] === 'news') return renderNews();
      if (parts[0] === 'lang' && parts[1]) {
        const lang = getLang(parts[1]);
        if (!lang) { location.hash = '#/'; return; }
        if (state.favLang !== lang.code) await loadFavorites(lang.code);
        switch (parts[2]) {
          case 'translate': return renderTranslate(lang);
          case 'words': return await renderWords(lang, parts[3] === 'common' ? 'common' : 'user');
          case 'explain': return renderExplain(lang);
          case 'memo': return await renderMemo(lang);
          case 'practice':
            if (parts[3]) return await renderPracticeScene(lang, parts[3], parts[4]);
            return await renderPracticeList(lang);
          default: return renderMenu(lang);
        }
      }
      return renderHome();
    } catch (e) {
      setTop({ back: '#/' });
      $app.innerHTML = errorHtml(e.message);
    }
  }
  window.addEventListener('hashchange', route);

  // ============================================================
  //  1ページ目：言語選択
  // ============================================================
  function renderHome() {
    setTop({ title: 'ことばノート' });
    const news = state.announcements.slice(0, 3);
    $app.innerHTML = `
      <section class="hero">
        <div class="logo">📖</div>
        <h1>ことばノート</h1>
        <p>学びたい言語を選んでください</p>
      </section>

      ${news.length ? `
      <section class="card news-banner">
        <div class="row between"><h3 style="margin:0">📢 お知らせ</h3><a href="#/news" class="small">すべて見る</a></div>
        ${news.map(a => `
          <div class="news-item">
            <div class="t">${a.pinned ? '<span class="pin">📌 固定</span>' : ''}${h(a.title)}</div>
            <div class="tiny muted">${fmtDate(a.created_at)}</div>
          </div>`).join('')}
      </section>` : ''}

      <section class="lang-grid">
        ${state.languages.map(l => `
          <button class="lang-btn" style="--c:${LANG_COLOR[l.code] || '#2f6fed'}" data-action="go" data-href="#/lang/${l.code}">
            ${l.admin_only ? '<span class="tag">管理者のみ</span>' : ''}
            <span class="flag">${h(l.flag || '🌐')}</span>
            <span class="name">${h(l.name_ja)}</span>
            <span class="native lang-text">${h(l.native_name)}</span>
          </button>`).join('') || '<div class="empty">言語を読み込めませんでした</div>'}
      </section>

      <a class="admin-link" href="#/admin">管理者</a>`;
  }

  // ============================================================
  //  2ページ目：メニュー
  // ============================================================
  function renderMenu(lang) {
    setTop({ title: lang.name_ja, sub: lang.native_name, back: '#/', lang: lang.code });
    const base = `#/lang/${lang.code}`;
    const items = [
      ['translate', '🔤', '翻訳', `日本語を入力すると、すぐに${lang.name_ja}に。読み方もカタカナで`],
      ['words', '📚', '単語帳', 'みんなで登録する単語と、よく使う一般単語の一覧'],
      ['explain', '🧑‍🏫', '解説', '例文から文法・読み方・アクセントを学ぶ'],
      ['practice', '💬', '練習', '会社・学校・お店など、日常の1コマを疑似会話で練習'],
      ['memo', '⭐', 'メモ', 'お気に入り登録した文や単語をまとめて確認'],
    ];
    $app.innerHTML = `
      <div class="lang-hero">
        <span class="flag">${h(lang.flag)}</span>
        <div><div class="n">${h(lang.name_ja)}</div><div class="muted lang-text">${h(lang.native_name)}</div></div>
      </div>
      <nav class="menu-grid">
        ${items.map(([p, ico, t, d]) => `
          <a class="menu-item" href="${base}/${p}">
            <span class="ico">${ico}</span>
            <span class="t">${t}</span>
            <span class="d">${h(d)}</span>
          </a>`).join('')}
      </nav>
      <section class="card mt">${rateControlHtml()}</section>`;
  }

  // ============================================================
  //  翻訳
  // ============================================================
  function historyKey(code) { return `kn_hist_${code}`; }
  function getHistory(code) { try { return JSON.parse(LS.get(historyKey(code), '[]')); } catch { return []; } }
  function pushHistory(code, text) {
    const list = [text, ...getHistory(code).filter(t => t !== text)].slice(0, 8);
    LS.set(historyKey(code), JSON.stringify(list));
  }

  function renderTranslate(lang) {
    setTop({ title: '翻訳', sub: lang.name_ja, back: `#/lang/${lang.code}`, lang: lang.code });
    $app.innerHTML = `
      <section class="card">
        <label class="label" for="tr-input">日本語で入力（単語でも文章でもOK）</label>
        <textarea id="tr-input" rows="3" maxlength="500" placeholder="例：駅はどこですか？"></textarea>
        <div class="row between mt">
          <span class="muted small" id="tr-count">0 / 500</span>
          <div class="row gap">
            <button class="btn ghost sm" id="tr-clear">クリア</button>
            <button class="btn primary" id="tr-go">翻訳する</button>
          </div>
        </div>
        <div id="tr-hist" class="mt"></div>
        <div class="mt">${rateControlHtml()}</div>
      </section>
      <section id="tr-result"></section>`;

    const input = document.getElementById('tr-input');
    const out = document.getElementById('tr-result');
    const count = document.getElementById('tr-count');
    const hist = document.getElementById('tr-hist');
    let seq = 0;

    function drawHistory() {
      const list = getHistory(lang.code);
      hist.innerHTML = list.length ? `<div class="tiny muted" style="margin-bottom:6px">最近の翻訳</div>
        <div class="history">${list.map((t, i) => `<button class="chip" data-hist="${i}">${h(t.length > 18 ? t.slice(0, 18) + '…' : t)}</button>`).join('')}</div>` : '';
      hist.querySelectorAll('[data-hist]').forEach(b => b.addEventListener('click', () => {
        input.value = list[+b.dataset.hist];
        onInput();
        run();
      }));
    }

    async function run() {
      const text = input.value.trim();
      if (!text) return;
      const my = ++seq;
      out.innerHTML = loadingHtml('翻訳中…');
      try {
        const r = await api('/api/translate', { method: 'POST', body: { lang: lang.code, text } });
        if (my !== seq) return;
        out.innerHTML = translationHtml(lang, text, r);
        pushHistory(lang.code, text);
        drawHistory();
      } catch (e) {
        if (my === seq) out.innerHTML = errorHtml(e.message);
      }
    }
    const runSoon = debounce(run, 800);

    function onInput(e) {
      count.textContent = `${input.value.length} / 500`;
      if (e && e.isComposing) return; // 日本語変換中は待つ
      if (!input.value.trim()) { seq++; out.innerHTML = ''; return; }
      if (e) runSoon();
    }
    input.addEventListener('input', onInput);
    input.addEventListener('compositionend', () => runSoon());
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); } });
    document.getElementById('tr-go').addEventListener('click', run);
    document.getElementById('tr-clear').addEventListener('click', () => { input.value = ''; onInput(); input.focus(); });

    drawHistory();
    if (state.prefill && state.prefill.translate) {
      input.value = state.prefill.translate;
      state.prefill = null;
      onInput();
      run();
    } else {
      input.focus();
    }
  }

  function translationHtml(lang, source, r) {
    const item = { lang: lang.code, kind: 'translation', source_text: source, target_text: r.translation, reading_kana: r.reading_kana, romanization: r.romanization };
    return `
      <article class="result">
        <div class="muted small">${h(source)}</div>
        <div class="big lang-text">${h(r.translation)}</div>
        ${r.reading_kana ? `<div class="kana">🗣 ${h(r.reading_kana)}</div>` : ''}
        ${r.romanization ? `<div class="roman">${h(r.romanization)}</div>` : ''}
        ${r.literal ? `<div class="small muted mt">直訳：${h(r.literal)}</div>` : ''}
        ${r.notes ? `<div class="note">💡 ${h(r.notes)}</div>` : ''}
        <div class="actions">
          ${speakBtn(r.translation, lang.code)}
          ${favBtn(item)}
          ${copyBtn(r.translation)}
          <button class="btn ghost sm" data-action="to-wordbook" data-i="${reg({ lang: lang.code, ja: source, word: r.translation, reading_kana: r.reading_kana, romanization: r.romanization })}">＋ 単語帳に登録</button>
          ${r.cached ? '<span class="tiny muted" style="margin-left:auto">保存済みの翻訳</span>' : ''}
        </div>
        ${(r.alternatives || []).map(a => `
          <div class="alt">
            <div class="body">
              <div class="tiny muted">別の言い方${a.nuance ? `：${h(a.nuance)}` : ''}</div>
              <div class="text lang-text">${h(a.text)}</div>
              ${a.reading_kana ? `<div class="kana small" style="color:var(--accent)">${h(a.reading_kana)}</div>` : ''}
              ${a.romanization ? `<div class="roman small">${h(a.romanization)}</div>` : ''}
            </div>
            ${speakBtn(a.text, lang.code)}
            ${favBtn({ lang: lang.code, kind: 'translation', source_text: source, target_text: a.text, reading_kana: a.reading_kana, romanization: a.romanization })}
          </div>`).join('')}
      </article>`;
  }

  actions['to-wordbook'] = (t) => {
    const o = registry[+t.dataset.i];
    state.prefill = { word: o };
    location.hash = `#/lang/${o.lang}/words/user`;
  };

  // ============================================================
  //  単語帳
  // ============================================================
  async function renderWords(lang, tab) {
    setTop({ title: '単語帳', sub: lang.name_ja, back: `#/lang/${lang.code}`, lang: lang.code });
    const base = `#/lang/${lang.code}/words`;
    const prefill = state.prefill && state.prefill.word;
    state.prefill = null;

    $app.innerHTML = `
      <nav class="tabs">
        <a href="${base}/user" class="${tab === 'user' ? 'on' : ''}">👥 みんなの単語</a>
        <a href="${base}/common" class="${tab === 'common' ? 'on' : ''}">📘 一般単語</a>
      </nav>

      ${tab === 'user' ? `
      <section class="card">
        <details class="register" ${prefill ? 'open' : ''}>
          <summary>単語を登録する</summary>
          <div class="inner">
            <div class="grid-2">
              <div class="field"><label class="label">日本語 *</label><input type="text" id="w-ja" maxlength="100" placeholder="例：りんご"></div>
              <div class="field"><label class="label">日本語の読み（ひらがな）</label><input type="text" id="w-jar" maxlength="100" placeholder="例：りんご"></div>
            </div>
            <button class="btn ghost sm" id="w-auto">✨ 意味と読み方を自動入力</button>
            <div class="grid-2 mt">
              <div class="field"><label class="label">${h(lang.name_ja)}（意味）*</label><input type="text" id="w-word" maxlength="200" class="lang-text"></div>
              <div class="field"><label class="label">読み方（カタカナ）</label><input type="text" id="w-kana" maxlength="200"></div>
            </div>
            ${lang.code !== 'en' ? `<div class="field"><label class="label">ローマ字${lang.code === 'zh' ? '（ピンイン）' : ''}</label><input type="text" id="w-rom" maxlength="200"></div>` : ''}
            <div class="field"><label class="label">ひとことメモ（使い方など）</label><input type="text" id="w-note" maxlength="300"></div>
            <div class="row between gap">
              <input type="text" id="w-nick" maxlength="30" placeholder="ニックネーム（任意）" style="max-width:220px" value="${h(LS.get('kn_nickname', ''))}">
              <button class="btn primary" id="w-save">登録する</button>
            </div>
            <p class="tiny muted" style="margin:10px 0 0">登録した単語は、この言語を学ぶ全員が見ることができます。</p>
          </div>
        </details>
      </section>` : ''}

      <div class="field"><input type="search" id="w-q" placeholder="🔍 日本語・${h(lang.name_ja)}・読み方で検索"></div>
      ${tab === 'common' ? '<div class="chips" id="w-cats" style="margin-bottom:6px"></div>' : ''}
      <section id="w-list">${loadingHtml()}</section>
      <div class="row" style="justify-content:center"><button class="btn ghost hidden" id="w-more">もっと見る</button></div>`;

    const listEl = document.getElementById('w-list');
    const moreBtn = document.getElementById('w-more');
    const q = document.getElementById('w-q');
    let offset = 0;
    let category = '';
    const LIMIT = tab === 'common' ? 200 : 40;
    let lastCat = null;

    async function load(reset) {
      if (reset) { offset = 0; lastCat = null; listEl.innerHTML = loadingHtml(); }
      const params = new URLSearchParams({ lang: lang.code, scope: tab, limit: LIMIT, offset });
      if (q.value.trim()) params.set('q', q.value.trim());
      if (category) params.set('category', category);
      try {
        const { items, hasMore } = await api(`/api/words?${params}`);
        let html = '';
        for (const w of items) {
          if (tab === 'common' && !category && w.category !== lastCat) {
            html += `<div class="cat-head">${h(w.category)}</div>`;
            lastCat = w.category;
          }
          html += wordCardHtml(lang, w, tab);
        }
        if (reset) listEl.innerHTML = html || `<div class="empty">${tab === 'user' ? 'まだ単語が登録されていません。最初の1語を登録してみましょう！' : '該当する単語がありません'}</div>`;
        else listEl.insertAdjacentHTML('beforeend', html);
        offset += items.length;
        moreBtn.classList.toggle('hidden', !hasMore);
      } catch (e) {
        listEl.innerHTML = errorHtml(e.message);
      }
    }
    moreBtn.addEventListener('click', () => load(false));
    q.addEventListener('input', debounce(() => load(true), 350));

    if (tab === 'common') {
      const catsEl = document.getElementById('w-cats');
      api(`/api/words/categories?lang=${lang.code}`).then(({ items }) => {
        catsEl.innerHTML = `<button class="chip on" data-cat="">すべて</button>` +
          items.map(c => `<button class="chip" data-cat="${h(c.category)}">${h(c.category)}<span class="count">${c.count}</span></button>`).join('');
        catsEl.querySelectorAll('[data-cat]').forEach(b => b.addEventListener('click', () => {
          category = b.dataset.cat;
          catsEl.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b));
          load(true);
        }));
      }).catch(() => { catsEl.innerHTML = ''; });
    }

    if (tab === 'user') setupRegisterForm(lang, prefill, () => load(true));
    await load(true);
  }

  function wordCardHtml(lang, w, scope) {
    const kind = scope === 'common' ? 'common_word' : 'user_word';
    const canDelete = scope === 'user' ? (w.is_mine || state.isAdmin) : state.isAdmin;
    return `
      <article class="word-card" id="wc-${scope}-${w.id}">
        <div class="main">
          <div class="ja">${h(w.ja)}${w.ja_reading && w.ja_reading !== w.ja ? `<span class="rd">（${h(w.ja_reading)}）</span>` : ''}</div>
          <div class="w lang-text">${h(w.word)}</div>
          ${w.reading_kana ? `<div class="kana">${h(w.reading_kana)}</div>` : ''}
          ${w.romanization ? `<div class="roman">${h(w.romanization)}</div>` : ''}
          ${w.note ? `<div class="small muted">📝 ${h(w.note)}</div>` : ''}
          ${scope === 'user' ? `<div class="tiny muted">${w.is_mine ? 'あなた' : h(w.nickname || '匿名')} ・ ${fmtDate(w.created_at)}</div>` : ''}
        </div>
        <div class="acts">
          ${speakBtn(w.word.split(' / ')[0], lang.code)}
          ${favBtn({ lang: lang.code, kind, source_text: w.ja, target_text: w.word, reading_kana: w.reading_kana, romanization: w.romanization })}
          ${canDelete ? `<button class="icon-btn del" data-action="del-word" data-scope="${scope}" data-id="${w.id}" title="削除" aria-label="削除">🗑</button>` : ''}
        </div>
      </article>`;
  }

  actions['del-word'] = async (t) => {
    const { scope, id } = t.dataset;
    if (!confirm('この単語を削除しますか？')) return;
    try {
      await api(scope === 'common' ? `/api/admin/common-words/${id}` : `/api/words/${id}`, { method: 'DELETE' });
      document.getElementById(`wc-${scope}-${id}`)?.remove();
      toast('削除しました');
    } catch (e) { toast(e.message); }
  };

  function setupRegisterForm(lang, prefill, onSaved) {
    const $ = id => document.getElementById(id);
    const f = { ja: $('w-ja'), jar: $('w-jar'), word: $('w-word'), kana: $('w-kana'), rom: $('w-rom'), note: $('w-note'), nick: $('w-nick') };
    if (prefill) {
      f.ja.value = prefill.ja || '';
      f.word.value = prefill.word || '';
      f.kana.value = prefill.reading_kana || '';
      if (f.rom) f.rom.value = prefill.romanization || '';
      setTimeout(() => f.ja.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
    }
    $('w-auto').addEventListener('click', async (e) => {
      const ja = f.ja.value.trim();
      if (!ja) { toast('先に日本語を入力してください'); f.ja.focus(); return; }
      const btn = e.currentTarget;
      btn.disabled = true; btn.textContent = '⏳ 調べています…';
      try {
        const r = await api('/api/translate', { method: 'POST', body: { lang: lang.code, text: ja } });
        f.word.value = r.translation || '';
        f.kana.value = r.reading_kana || '';
        if (f.rom) f.rom.value = r.romanization || '';
        if (!f.note.value && r.notes) f.note.value = r.notes.slice(0, 300);
        toast('自動入力しました。必要なら修正してください');
      } catch (err) { toast(err.message); }
      finally { btn.disabled = false; btn.textContent = '✨ 意味と読み方を自動入力'; }
    });
    $('w-save').addEventListener('click', async (e) => {
      const body = {
        lang: lang.code, ja: f.ja.value.trim(), ja_reading: f.jar.value.trim(), word: f.word.value.trim(),
        reading_kana: f.kana.value.trim(), romanization: f.rom ? f.rom.value.trim() : '', note: f.note.value.trim(), nickname: f.nick.value.trim(),
      };
      if (!body.ja || !body.word) { toast('日本語と意味は必須です'); return; }
      LS.set('kn_nickname', body.nickname);
      e.currentTarget.disabled = true;
      try {
        await api('/api/words', { method: 'POST', body });
        toast('登録しました！');
        ['ja', 'jar', 'word', 'kana', 'rom', 'note'].forEach(k => { if (f[k]) f[k].value = ''; });
        onSaved();
      } catch (err) { toast(err.message); }
      finally { e.currentTarget.disabled = false; }
    });
  }

  // ============================================================
  //  解説
  // ============================================================
  function renderExplain(lang) {
    setTop({ title: '解説', sub: lang.name_ja, back: `#/lang/${lang.code}`, lang: lang.code });
    const presets = [...(EXPLAIN_PRESETS[lang.code] || []), ...EXPLAIN_PRESETS._common];
    $app.innerHTML = `
      <section class="card">
        <label class="label" for="ex-input">知りたい文法・テーマ・文章を入力</label>
        <div class="row gap" style="flex-wrap:nowrap">
          <input type="text" id="ex-input" maxlength="200" placeholder="例：過去形 / 「〜したことがある」/ 例文をそのまま">
          <button class="btn primary" id="ex-go">解説</button>
        </div>
        <div class="tiny muted mt" style="margin-bottom:6px">よく使うテーマ</div>
        <div class="chips">${presets.map((p, i) => `<button class="chip" data-preset="${i}">${h(p)}</button>`).join('')}</div>
      </section>
      <section id="ex-result"></section>`;

    const input = document.getElementById('ex-input');
    const out = document.getElementById('ex-result');
    let seq = 0;
    async function run(refresh = false) {
      const topic = input.value.trim();
      if (!topic) { input.focus(); return; }
      const my = ++seq;
      out.innerHTML = loadingHtml('例文と解説を作っています…（10秒ほどかかります）');
      try {
        const r = await api('/api/explain', { method: 'POST', body: { lang: lang.code, topic, refresh } });
        if (my === seq) {
          out.innerHTML = explainHtml(lang, r);
          const rb = document.getElementById('ex-refresh');
          if (rb) rb.addEventListener('click', () => run(true));
        }
      } catch (e) { if (my === seq) out.innerHTML = errorHtml(e.message); }
    }
    document.getElementById('ex-go').addEventListener('click', () => run());
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) run(); });
    $app.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => {
      input.value = presets[+b.dataset.preset];
      run();
    }));
  }

  function explainHtml(lang, r) {
    const blocks = (list) => list.map(g => `<div class="g-block">${g.heading ? `<h4>${h(g.heading)}</h4>` : ''}<p>${h(g.body)}</p></div>`).join('');
    return `
      <article class="card">
        <h2>${h(r.title)}</h2>
        ${r.summary ? `<p style="margin:0;color:var(--ink-2)">${h(r.summary)}</p>` : ''}
      </article>
      ${r.examples.length ? `
      <article class="card">
        <div class="row between gap" style="margin-bottom:6px"><h3 style="margin:0">📝 例文</h3>
          <button class="btn ghost sm" data-speak="${reg({ text: r.examples.map(e => e.text), lang: lang.code })}">▶ 例文をすべて読む</button></div>
        ${rateControlHtml()}
        ${r.examples.map(ex => `
          <div class="ex-item">
            <div class="body">
              <div class="text lang-text">${h(ex.text)}</div>
              ${ex.reading_kana ? `<div class="kana">${h(ex.reading_kana)}</div>` : ''}
              ${ex.romanization ? `<div class="roman small muted"><i>${h(ex.romanization)}</i></div>` : ''}
              <div class="ja">${h(ex.ja)}</div>
              ${ex.point ? `<div class="pt">${h(ex.point)}</div>` : ''}
            </div>
            <div class="row" style="flex-direction:column;gap:4px">
              ${speakBtn(ex.text, lang.code)}
              ${favBtn({ lang: lang.code, kind: 'explanation', source_text: ex.ja, target_text: ex.text, reading_kana: ex.reading_kana, romanization: ex.romanization })}
            </div>
          </div>`).join('')}
      </article>` : ''}
      ${r.grammar.length ? `<article class="card"><h3>📐 文法のポイント</h3>${blocks(r.grammar)}</article>` : ''}
      ${r.pronunciation.length ? `<article class="card"><h3>🗣 読み方・アクセント</h3>${blocks(r.pronunciation)}</article>` : ''}
      ${r.tips.length ? `<article class="card"><h3>✅ 学習のコツ・よくある間違い</h3><ul class="tips">${r.tips.map(t => `<li>${h(t)}</li>`).join('')}</ul></article>` : ''}
      <div class="row between small muted" style="padding:0 4px">
        <span>※ AIが作成した解説です。気になる点は辞書などでも確認してください。</span>
        ${state.isAdmin ? '<button class="btn ghost sm" id="ex-refresh">🔄 作り直す（管理者）</button>' : ''}
      </div>`;
  }

  // ============================================================
  //  メモ（お気に入り一覧）
  // ============================================================
  async function renderMemo(lang) {
    setTop({ title: 'メモ', sub: lang.name_ja, back: `#/lang/${lang.code}`, lang: lang.code });
    $app.innerHTML = `
      <div class="chips" id="m-kinds" style="margin-bottom:12px">
        ${[['', 'すべて'], ['translation', '翻訳'], ['user_word', 'みんなの単語'], ['common_word', '一般単語'], ['explanation', '解説'], ['practice', '練習']]
          .map(([k, l], i) => `<button class="chip ${i === 0 ? 'on' : ''}" data-kind="${k}">${l}</button>`).join('')}
      </div>
      <div class="field"><input type="search" id="m-q" placeholder="🔍 メモを検索"></div>
      <section id="m-list">${loadingHtml()}</section>
      <p class="tiny muted" style="text-align:center">メモはこの端末に紐づいて保存されます。</p>`;

    const items = await loadFavorites(lang.code);
    let kind = '';
    const listEl = document.getElementById('m-list');
    const q = document.getElementById('m-q');

    function draw() {
      const kw = q.value.trim().toLowerCase();
      const list = [...state.favorites.values()]
        .filter(f => !kind || f.kind === kind)
        .filter(f => !kw || [f.source_text, f.target_text, f.reading_kana, f.romanization, f.note].join(' ').toLowerCase().includes(kw));
      listEl.innerHTML = list.length ? list.map(f => `
        <article class="word-card" id="memo-${f.id}">
          <div class="main">
            <div class="ja"><span class="kind-tag">${KIND_LABEL[f.kind] || f.kind}</span>${h(f.source_text)}</div>
            <div class="w lang-text">${h(f.target_text)}</div>
            ${f.reading_kana ? `<div class="kana">${h(f.reading_kana)}</div>` : ''}
            ${f.romanization ? `<div class="roman">${h(f.romanization)}</div>` : ''}
            <textarea class="memo-note" data-note="${f.id}" rows="1" maxlength="1000" placeholder="自分用のメモを書く…">${h(f.note)}</textarea>
            <div class="tiny muted">${fmtDate(f.created_at)}</div>
          </div>
          <div class="acts">
            ${speakBtn(f.target_text, lang.code)}
            <button class="icon-btn del" data-action="del-memo" data-id="${f.id}" title="メモから削除" aria-label="削除">🗑</button>
          </div>
        </article>`).join('')
        : `<div class="empty">${items.length ? '該当するメモがありません' : 'まだメモがありません。<br>翻訳・単語帳・解説の ☆ を押すとここに保存されます。'}</div>`;

      listEl.querySelectorAll('[data-note]').forEach(ta => {
        const original = ta.value;
        ta.addEventListener('blur', async () => {
          if (ta.value === original) return;
          try {
            const row = await api(`/api/favorites/${ta.dataset.note}`, { method: 'PATCH', body: { note: ta.value } });
            state.favorites.set(favKey(row.lang, row.source_text, row.target_text), row);
            toast('メモを保存しました');
          } catch (e) { toast(e.message); }
        });
      });
    }
    document.querySelectorAll('#m-kinds [data-kind]').forEach(b => b.addEventListener('click', () => {
      kind = b.dataset.kind;
      document.querySelectorAll('#m-kinds .chip').forEach(x => x.classList.toggle('on', x === b));
      draw();
    }));
    q.addEventListener('input', debounce(draw, 200));
    draw();
  }

  actions['del-memo'] = async (t) => {
    const id = +t.dataset.id;
    if (!confirm('このメモを削除しますか？')) return;
    try {
      await api(`/api/favorites/${id}`, { method: 'DELETE' });
      for (const [k, v] of state.favorites) if (v.id === id) state.favorites.delete(k);
      document.getElementById(`memo-${id}`)?.remove();
      toast('削除しました');
    } catch (e) { toast(e.message); }
  };

  // ============================================================
  //  練習（疑似会話）
  // ============================================================
  let sceneCache = null;
  async function loadScenes() {
    if (!sceneCache) sceneCache = await api('/api/practice/scenes');
    return sceneCache;
  }

  async function renderPracticeList(lang) {
    setTop({ title: '練習', sub: lang.name_ja, back: `#/lang/${lang.code}`, lang: lang.code });
    $app.innerHTML = loadingHtml();
    const { groups } = await loadScenes();
    const base = `#/lang/${lang.code}/practice`;
    $app.innerHTML = `
      <section class="card">
        <h3 style="margin-bottom:4px">💬 疑似会話で練習しよう</h3>
        <p class="small muted" style="margin:0">場面を選ぶと、3〜4往復のお手本会話が見られます。慣れたら「会話してみる」で、AIの相手と${h(lang.name_ja)}で会話しましょう。</p>
        <div class="row gap mt" style="flex-wrap:nowrap">
          <input type="text" id="pr-custom" maxlength="100" placeholder="自由に場面を入力（例：美容院で髪型を伝える）">
          <button class="btn primary" id="pr-custom-go">練習</button>
        </div>
      </section>
      ${groups.map(g => `
        <div class="cat-head">${h(g.group)}</div>
        <div class="scene-grid">
          ${g.scenes.map(s => `
            <a class="scene-card" href="${base}/${s.key}">
              <span class="ico">${s.icon}</span>
              <span class="t">${h(s.title)}</span>
              <span class="d">相手：${h(s.roleA)}</span>
            </a>`).join('')}
        </div>`).join('')}`;
    const input = document.getElementById('pr-custom');
    const go = () => {
      const t = input.value.trim();
      if (!t) { input.focus(); return; }
      location.hash = `${base}/custom/${encodeURIComponent(t)}`;
    };
    document.getElementById('pr-custom-go').addEventListener('click', go);
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) go(); });
  }

  async function renderPracticeScene(lang, sceneKey, topic) {
    const back = `#/lang/${lang.code}/practice`;
    setTop({ title: '練習', sub: lang.name_ja, back, lang: lang.code });
    $app.innerHTML = loadingHtml();
    const { groups, variants } = await loadScenes();
    let scene;
    if (sceneKey === 'custom') {
      if (!topic) { location.hash = back; return; }
      scene = { key: 'custom', icon: '✏️', title: topic, situation: topic, roleA: '会話の相手', roleB: 'あなた' };
    } else {
      scene = groups.flatMap(g => g.scenes).find(s => s.key === sceneKey);
      if (!scene) { location.hash = back; return; }
    }
    const body = { lang: lang.code, scene: scene.key, topic: topic || undefined };
    const sv = `kn_variant_${lang.code}_${scene.key === 'custom' ? 'c' : scene.key}`;
    let variant = Math.min(+LS.get(sv, 0) || 0, variants - 1);
    let script = null;
    let tab = 'script';

    $app.innerHTML = `
      <section class="card scene-head">
        <div class="row gap" style="flex-wrap:nowrap;align-items:flex-start">
          <span class="scene-ico">${scene.icon}</span>
          <div style="min-width:0">
            <h2 style="margin:0">${h(scene.title)}</h2>
            <div class="small muted" id="sc-situation">${h(scene.situation)}</div>
            <div class="tiny mt"><span class="role a">相手：${h(scene.roleA)}</span><span class="role b">${h(myRole(scene))}</span></div>
          </div>
        </div>
      </section>
      <nav class="tabs">
        <a href="#" data-tab="script" class="on">📖 お手本の会話</a>
        <a href="#" data-tab="chat">💬 会話してみる</a>
      </nav>
      <section id="sc-body">${loadingHtml()}</section>`;

    const out = document.getElementById('sc-body');
    $app.querySelectorAll('[data-tab]').forEach(a => a.addEventListener('click', e => {
      e.preventDefault();
      switchTab(a.dataset.tab);
    }));

    function switchTab(t) {
      tab = t;
      $app.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('on', x.dataset.tab === t));
      if (window.speechSynthesis) window.speechSynthesis.cancel();
      if (t === 'script') drawScript(); else drawChat();
    }

    async function ensureScript(refresh = false) {
      if (script && !refresh) return script;
      out.innerHTML = loadingHtml('会話を用意しています…（はじめての場面は10秒ほどかかります）');
      script = await api('/api/practice/script', { method: 'POST', body: { ...body, variant, refresh } });
      if (script.situation) document.getElementById('sc-situation').textContent = script.situation;
      return script;
    }

    // ---------- お手本の会話 ----------
    async function drawScript(refresh = false) {
      try { await ensureScript(refresh); } catch (e) { out.innerHTML = errorHtml(e.message); return; }
      if (tab !== 'script') return;
      const showJa = LS.get('kn_pr_ja', '1') === '1';
      const showKana = LS.get('kn_pr_kana', '1') === '1';
      out.innerHTML = `
        <section class="card">
          <div class="row between gap">
            <div class="row gap small">
              <label class="row gap"><input type="checkbox" id="pr-ja" ${showJa ? 'checked' : ''}> 日本語訳</label>
              <label class="row gap"><input type="checkbox" id="pr-kana" ${showKana ? 'checked' : ''}> 読み方</label>
            </div>
            <button class="btn primary sm" data-speak="${reg({ text: script.lines.map(l => l.text), lang: lang.code })}">▶ 会話を再生</button>
          </div>
          <div class="row gap mt">
            <span class="tiny muted">パターン</span>
            ${Array.from({ length: variants }, (_, i) => `<button class="chip sm ${i === variant ? 'on' : ''}" data-variant="${i}">${i + 1}</button>`).join('')}
            ${state.isAdmin ? '<button class="chip sm" id="pr-regen" title="管理者のみ">🔄 作り直す</button>' : ''}
          </div>
          <div class="mt">${rateControlHtml()}</div>
        </section>
        <section class="chat ${showJa ? '' : 'hide-ja'} ${showKana ? '' : 'hide-kana'}" id="pr-lines">
          ${script.lines.map(l => bubbleHtml(lang, l, l.speaker === 'B' ? 'me' : 'them', l.speaker === 'B' ? scene.roleB : scene.roleA)).join('')}
        </section>
        ${script.key_phrases.length ? `
        <section class="card">
          <h3>🔑 覚えたいフレーズ</h3>
          ${script.key_phrases.map(k => `
            <div class="ex-item">
              <div class="body">
                <div class="text lang-text">${h(k.text)}</div>
                ${k.reading_kana ? `<div class="kana">${h(k.reading_kana)}</div>` : ''}
                <div class="ja">${h(k.ja)}</div>
                ${k.note ? `<div class="pt">${h(k.note)}</div>` : ''}
              </div>
              <div class="row" style="flex-direction:column;gap:4px">
                ${speakBtn(k.text, lang.code)}
                ${favBtn({ lang: lang.code, kind: 'practice', source_text: k.ja, target_text: k.text, reading_kana: k.reading_kana, romanization: k.romanization })}
              </div>
            </div>`).join('')}
        </section>` : ''}
        ${script.culture_note ? `<section class="card note">🌏 ${h(script.culture_note)}</section>` : ''}
        <button class="btn primary" style="width:100%;padding:14px" id="pr-to-chat">💬 この場面で会話してみる</button>`;

      const linesEl = document.getElementById('pr-lines');
      document.getElementById('pr-ja').addEventListener('change', e => { LS.set('kn_pr_ja', e.target.checked ? '1' : '0'); linesEl.classList.toggle('hide-ja', !e.target.checked); });
      document.getElementById('pr-kana').addEventListener('change', e => { LS.set('kn_pr_kana', e.target.checked ? '1' : '0'); linesEl.classList.toggle('hide-kana', !e.target.checked); });
      out.querySelectorAll('[data-variant]').forEach(b => b.addEventListener('click', () => {
        variant = +b.dataset.variant;
        LS.set(sv, variant);
        script = null;
        drawScript();
      }));
      document.getElementById('pr-regen')?.addEventListener('click', () => drawScript(true));
      document.getElementById('pr-to-chat').addEventListener('click', () => { switchTab('chat'); window.scrollTo({ top: 0, behavior: 'smooth' }); });
    }

    // ---------- 会話してみる ----------
    async function drawChat() {
      try { await ensureScript(); } catch (e) { out.innerHTML = errorHtml(e.message); return; }
      if (tab !== 'chat') return;
      const first = script.lines[0];
      const firstHint = script.lines[1] && script.lines[1].speaker === 'B' ? [script.lines[1]] : [];
      const history = [{ role: 'partner', text: first.text }];
      let hints = firstHint;
      let busy = false;
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      const auto = () => LS.get('kn_pr_auto', '1') === '1';

      out.innerHTML = `
        <section class="card">
          <div class="small">${scene.roleB !== 'あなた' ? `あなたは<b>「${h(scene.roleB.replace(/（あなた）/, ''))}」</b>の役です。` : ''}相手（${h(scene.roleA)}）のセリフに${h(lang.name_ja)}で返事をしましょう。日本語で考えて「🔁 訳す」を押すと、${h(lang.name_ja)}に直して入力欄に入ります。</div>
          <div class="row between gap mt">
            <label class="row gap small"><input type="checkbox" id="ch-auto" ${auto() ? 'checked' : ''}> 相手のセリフを自動で読み上げ</label>
            <span class="tiny muted" id="ch-progress">0 / ${sceneCache.maxTurns} 往復</span>
          </div>
        </section>
        <section class="chat" id="ch-log"></section>
        <section id="ch-end"></section>
        <section class="chat-input card" id="ch-input">
          <div id="ch-hints"></div>
          <textarea id="ch-text" rows="2" maxlength="300" placeholder="${h(lang.name_ja)}で返事を入力（日本語でもOK）"></textarea>
          <div class="row between gap mt">
            <div class="row gap">
              ${SR ? '<button class="btn ghost sm" id="ch-mic" title="音声入力">🎤 話す</button>' : ''}
              <button class="btn ghost sm" id="ch-tr" title="日本語を翻訳して入力">🔁 訳す</button>
            </div>
            <button class="btn primary" id="ch-send">送信</button>
          </div>
        </section>`;

      const log = document.getElementById('ch-log');
      const input = document.getElementById('ch-text');
      const hintsEl = document.getElementById('ch-hints');
      const progress = document.getElementById('ch-progress');
      const sendBtn = document.getElementById('ch-send');
      document.getElementById('ch-auto').addEventListener('change', e => LS.set('kn_pr_auto', e.target.checked ? '1' : '0'));

      function addPartner(line) {
        log.insertAdjacentHTML('beforeend', bubbleHtml(lang, line, 'them', scene.roleA, true));
        if (auto()) speak(line.text, lang.code);
        setTimeout(() => document.getElementById('ch-input')?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 100);
      }
      function scrollChat() {
        const last = log.lastElementChild;
        if (last) last.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      function drawHints() {
        hintsEl.innerHTML = hints.length ? `
          <details class="hints">
            <summary>💡 ヒント（返事の例）</summary>
            ${hints.map((hn, i) => `
              <button class="hint" data-hint="${i}">
                <span class="lang-text">${h(hn.text)}</span>
                <span class="tiny muted">${h(hn.reading_kana)}${hn.ja ? ` ／ ${h(hn.ja)}` : ''}</span>
              </button>`).join('')}
          </details>` : '';
        hintsEl.querySelectorAll('[data-hint]').forEach(b => b.addEventListener('click', () => {
          input.value = hints[+b.dataset.hint].text;
          input.focus();
        }));
      }

      addPartner(first);
      drawHints();

      document.getElementById('ch-tr').addEventListener('click', async (e) => {
        const text = input.value.trim();
        if (!text) { toast('日本語で言いたいことを入力してください'); input.focus(); return; }
        const btn = e.currentTarget;
        btn.disabled = true; btn.textContent = '⏳';
        try {
          const r = await api('/api/translate', { method: 'POST', body: { lang: lang.code, text } });
          input.value = r.translation;
          toast(r.reading_kana ? `読み方：${r.reading_kana}` : '翻訳しました');
        } catch (err) { toast(err.message); }
        finally { btn.disabled = false; btn.textContent = '🔁 訳す'; }
      });

      const mic = document.getElementById('ch-mic');
      if (mic) {
        let rec = null;
        mic.addEventListener('click', () => {
          if (rec) { rec.stop(); return; }
          rec = new SR();
          rec.lang = lang.speech_lang || 'en-US';
          rec.interimResults = true;
          rec.onresult = (ev) => { input.value = Array.from(ev.results).map(r => r[0].transcript).join(''); };
          rec.onerror = () => toast(`${lang.name_ja}の音声入力に対応していない可能性があります`);
          rec.onend = () => { rec = null; mic.textContent = '🎤 話す'; mic.classList.remove('rec'); };
          mic.textContent = '⏹ 停止'; mic.classList.add('rec');
          if (window.speechSynthesis) window.speechSynthesis.cancel();
          rec.start();
        });
      }

      async function send() {
        const text = input.value.trim();
        if (!text || busy) return;
        busy = true; sendBtn.disabled = true;
        const userIdx = reg({});
        log.insertAdjacentHTML('beforeend', `
          <div class="bubble-row me">
            <div class="bubble me"><div class="who">あなた</div><div class="txt lang-text">${h(text)}</div></div>
          </div>
          <div class="feedback-slot" id="fb-${userIdx}">${loadingHtml('相手が考えています…')}</div>`);
        input.value = '';
        scrollChat();
        try {
          const r = await api('/api/practice/reply', { method: 'POST', body: { ...body, history, text } });
          history.push({ role: 'user', text }, { role: 'partner', text: r.reply.text });
          document.getElementById(`fb-${userIdx}`).outerHTML = feedbackHtml(lang, r.feedback, text);
          progress.textContent = `${r.turn} / ${r.maxTurns} 往復`;
          if (r.reply.text) addPartner(r.reply);
          hints = r.hints || [];
          drawHints();
          if (r.done) finish(r.summary);
        } catch (e) {
          document.getElementById(`fb-${userIdx}`).innerHTML = errorHtml(e.message);
          input.value = text;
        } finally {
          busy = false; sendBtn.disabled = false;
        }
      }
      sendBtn.addEventListener('click', send);
      input.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });

      function finish(summary) {
        document.getElementById('ch-input').classList.add('hidden');
        document.getElementById('ch-end').innerHTML = `
          <section class="card finish">
            <h3>🎉 会話おつかれさまでした！</h3>
            ${summary ? `<p style="margin:0 0 12px;white-space:pre-wrap">${h(summary)}</p>` : ''}
            <div class="row gap">
              <button class="btn primary" id="ch-again">🔁 もう一度</button>
              <button class="btn ghost" id="ch-model">📖 お手本を見る</button>
              <a class="btn ghost" href="${back}" style="text-decoration:none;color:inherit">別の場面へ</a>
            </div>
          </section>`;
        document.getElementById('ch-again').addEventListener('click', () => drawChat());
        document.getElementById('ch-model').addEventListener('click', () => switchTab('script'));
        setTimeout(() => document.getElementById('ch-end').scrollIntoView({ behavior: 'smooth' }), 300);
      }
    }

    drawScript();
  }

  function myRole(scene) {
    const r = (scene.roleB || '').replace(/（あなた）/, '');
    return r && r !== 'あなた' ? `あなた：${r}` : 'あなた';
  }

  function bubbleHtml(lang, l, side, who, jaToggle = false) {
    const fav = favBtn({ lang: lang.code, kind: 'practice', source_text: l.ja, target_text: l.text, reading_kana: l.reading_kana, romanization: l.romanization });
    return `
      <div class="bubble-row ${side}">
        <div class="bubble ${side}">
          <div class="who">${h(who)}</div>
          <div class="txt lang-text">${h(l.text)}</div>
          ${l.reading_kana ? `<div class="b-kana">${h(l.reading_kana)}</div>` : ''}
          ${l.romanization && lang.code !== 'en' ? `<div class="b-roman">${h(l.romanization)}</div>` : ''}
          ${l.ja ? (jaToggle
            ? `<details class="b-ja-toggle"><summary>訳を見る</summary><div class="b-ja">${h(l.ja)}</div></details>`
            : `<div class="b-ja">${h(l.ja)}</div>`) : ''}
        </div>
        <div class="b-acts">${speakBtn(l.text, lang.code)}${fav}</div>
      </div>`;
  }

  function feedbackHtml(lang, fb, original) {
    const head = { great: ['✅', 'すばらしい！自然な言い方です'], good: ['👍', '伝わります！'], fix: ['✏️', 'こう言うともっと良くなります'] }[fb.level];
    const showCorrected = fb.corrected && fb.corrected.trim() !== original.trim();
    const showNatural = fb.natural && fb.natural !== fb.corrected && fb.natural.trim() !== original.trim();
    return `
      <div class="feedback ${fb.level}">
        <div class="fb-head">${head[0]} ${head[1]}</div>
        ${showCorrected ? `<div class="fb-line"><span class="tiny muted">正しくは</span><div class="lang-text"><b>${h(fb.corrected)}</b></div>${fb.corrected_kana ? `<div class="tiny" style="color:var(--accent)">${h(fb.corrected_kana)}</div>` : ''}<div class="fb-acts">${speakBtn(fb.corrected, lang.code)}</div></div>` : ''}
        ${showNatural ? `<div class="fb-line"><span class="tiny muted">より自然な言い方</span><div class="lang-text"><b>${h(fb.natural)}</b></div>${fb.natural_kana ? `<div class="tiny" style="color:var(--accent)">${h(fb.natural_kana)}</div>` : ''}<div class="fb-acts">${speakBtn(fb.natural, lang.code)}</div></div>` : ''}
        ${fb.comment ? `<div class="small">${h(fb.comment)}</div>` : ''}
      </div>`;
  }

  // ============================================================
  //  お知らせ
  // ============================================================
  function renderNews() {
    if (state.announcements.length) LS.set('kn_seen_news', Math.max(...state.announcements.map(a => a.id)));
    setTop({ title: 'お知らせ', back: '#/' });
    $app.innerHTML = `
      <section class="card">
        ${state.announcements.length ? state.announcements.map(a => `
          <div class="news-item">
            <div class="t">${a.pinned ? '<span class="pin">📌 固定</span>' : ''}${h(a.title)}</div>
            <div class="tiny muted">${fmtDate(a.created_at)}</div>
            ${a.body ? `<div class="b">${h(a.body)}</div>` : ''}
          </div>`).join('') : '<div class="empty">お知らせはありません</div>'}
      </section>`;
  }

  async function loadAnnouncements() {
    try { state.announcements = (await api('/api/announcements')).items; } catch { state.announcements = []; }
  }

  // ============================================================
  //  管理者
  // ============================================================
  async function loadLanguages() {
    const { languages, admin } = await api('/api/languages');
    state.languages = languages;
    state.isAdmin = admin;
    if (state.token && !admin) logoutAdmin(true);
  }

  function logoutAdmin(silent) {
    state.token = null;
    state.isAdmin = false;
    LS.del('kn_admin_token');
    if (!silent) toast('ログアウトしました');
  }

  async function renderAdmin(tab) {
    setTop({ title: '管理者ページ', back: '#/' });
    if (!state.isAdmin) return renderAdminLogin();

    const tabs = [['news', '📢 お知らせ'], ['words', '📚 単語管理'], ['generate', '✨ 一般単語追加'], ['langs', '🌐 言語設定'], ['stats', '📊 統計']];
    $app.innerHTML = `
      <div class="chips" style="margin-bottom:14px">
        ${tabs.map(([k, l]) => `<a class="chip ${tab === k ? 'on' : ''}" href="#/admin/${k}" style="text-decoration:none;color:inherit">${l}</a>`).join('')}
        <button class="chip" data-action="admin-logout" style="margin-left:auto">ログアウト</button>
      </div>
      <section id="adm">${loadingHtml()}</section>`;
    const el = document.getElementById('adm');
    try {
      if (tab === 'words') return await adminWords(el);
      if (tab === 'generate') return await adminGenerate(el);
      if (tab === 'langs') return await adminLangs(el);
      if (tab === 'stats') return await adminStats(el);
      return adminNews(el);
    } catch (e) { el.innerHTML = errorHtml(e.message); }
  }

  actions['admin-logout'] = async () => {
    logoutAdmin(false);
    await loadLanguages().catch(() => {});
    state.favLang = null;
    location.hash = '#/';
  };

  function renderAdminLogin() {
    $app.innerHTML = `
      <section class="card" style="max-width:420px;margin:40px auto">
        <h2>🔐 管理者ログイン</h2>
        <div class="field"><input type="password" id="adm-pw" placeholder="パスワード" autocomplete="current-password"></div>
        <button class="btn primary" id="adm-login" style="width:100%">ログイン</button>
        <div id="adm-err" class="mt"></div>
      </section>`;
    const pw = document.getElementById('adm-pw');
    pw.focus();
    const submit = async () => {
      const btn = document.getElementById('adm-login');
      btn.disabled = true;
      try {
        const { token } = await api('/api/admin/login', { method: 'POST', body: { password: pw.value } });
        state.token = token;
        LS.set('kn_admin_token', token);
        await loadLanguages();
        state.favLang = null;
        toast('管理者としてログインしました');
        route();
      } catch (e) {
        document.getElementById('adm-err').innerHTML = errorHtml(e.message);
        btn.disabled = false;
      }
    };
    document.getElementById('adm-login').addEventListener('click', submit);
    pw.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
  }

  // --- お知らせ管理 ---
  function adminNews(el) {
    let editing = null;
    function draw() {
      el.innerHTML = `
        <section class="card">
          <h3>${editing ? 'お知らせを編集' : '新しいお知らせ'}</h3>
          <div class="field"><input type="text" id="an-title" maxlength="100" placeholder="タイトル" value="${h(editing?.title || '')}"></div>
          <div class="field"><textarea id="an-body" rows="4" maxlength="3000" placeholder="本文">${h(editing?.body || '')}</textarea></div>
          <div class="row between gap">
            <label class="row gap small"><input type="checkbox" id="an-pin" ${editing?.pinned ? 'checked' : ''}> 📌 上部に固定</label>
            <div class="row gap">
              ${editing ? '<button class="btn ghost" id="an-cancel">キャンセル</button>' : ''}
              <button class="btn primary" id="an-save">${editing ? '更新する' : '公開する'}</button>
            </div>
          </div>
        </section>
        <section class="card">
          <h3>公開中のお知らせ</h3>
          ${state.announcements.length ? state.announcements.map(a => `
            <div class="news-item row between gap" style="flex-wrap:nowrap;align-items:flex-start">
              <div style="flex:1;min-width:0">
                <div class="t">${a.pinned ? '<span class="pin">📌</span>' : ''}${h(a.title)}</div>
                <div class="tiny muted">${fmtDate(a.created_at)}</div>
                ${a.body ? `<div class="b">${h(a.body)}</div>` : ''}
              </div>
              <button class="btn ghost sm" data-edit="${a.id}">編集</button>
              <button class="btn danger sm" data-delann="${a.id}">削除</button>
            </div>`).join('') : '<div class="empty">まだありません</div>'}
        </section>`;

      document.getElementById('an-save').addEventListener('click', async () => {
        const body = { title: document.getElementById('an-title').value, body: document.getElementById('an-body').value, pinned: document.getElementById('an-pin').checked };
        try {
          if (editing) await api(`/api/admin/announcements/${editing.id}`, { method: 'PUT', body });
          else await api('/api/admin/announcements', { method: 'POST', body });
          toast(editing ? '更新しました' : '公開しました');
          editing = null;
          await loadAnnouncements();
          draw();
        } catch (e) { toast(e.message); }
      });
      document.getElementById('an-cancel')?.addEventListener('click', () => { editing = null; draw(); });
      el.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => {
        editing = state.announcements.find(a => a.id === +b.dataset.edit);
        draw();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }));
      el.querySelectorAll('[data-delann]').forEach(b => b.addEventListener('click', async () => {
        if (!confirm('このお知らせを削除しますか？')) return;
        try {
          await api(`/api/admin/announcements/${b.dataset.delann}`, { method: 'DELETE' });
          await loadAnnouncements();
          draw();
          toast('削除しました');
        } catch (e) { toast(e.message); }
      }));
    }
    draw();
  }

  // --- 単語管理 ---
  async function adminWords(el) {
    el.innerHTML = `
      <section class="card">
        <div class="grid-2">
          <select id="aw-lang">${state.languages.map(l => `<option value="${l.code}">${h(l.flag)} ${h(l.name_ja)}</option>`).join('')}</select>
          <select id="aw-scope"><option value="user">みんなの単語（ユーザー登録）</option><option value="common">一般単語</option></select>
        </div>
        <div class="field mt"><input type="search" id="aw-q" placeholder="🔍 検索"></div>
        <p class="tiny muted" style="margin:0">🗑 ボタンで削除できます。</p>
      </section>
      <section id="aw-list"></section>
      <div class="row" style="justify-content:center"><button class="btn ghost hidden" id="aw-more">もっと見る</button></div>`;
    const langSel = document.getElementById('aw-lang');
    const scopeSel = document.getElementById('aw-scope');
    const q = document.getElementById('aw-q');
    const listEl = document.getElementById('aw-list');
    const more = document.getElementById('aw-more');
    let offset = 0;
    async function load(reset) {
      if (reset) { offset = 0; listEl.innerHTML = loadingHtml(); }
      const lang = getLang(langSel.value);
      const params = new URLSearchParams({ lang: lang.code, scope: scopeSel.value, limit: 100, offset });
      if (q.value.trim()) params.set('q', q.value.trim());
      try {
        const { items, hasMore } = await api(`/api/words?${params}`);
        const html = items.map(w => wordCardHtml(lang, w, scopeSel.value)).join('');
        if (reset) listEl.innerHTML = html || '<div class="empty">単語がありません</div>';
        else listEl.insertAdjacentHTML('beforeend', html);
        offset += items.length;
        more.classList.toggle('hidden', !hasMore);
      } catch (e) { listEl.innerHTML = errorHtml(e.message); }
    }
    langSel.addEventListener('change', () => load(true));
    scopeSel.addEventListener('change', () => load(true));
    q.addEventListener('input', debounce(() => load(true), 350));
    more.addEventListener('click', () => load(false));
    await load(true);
  }

  // --- 一般単語の追加 ---
  async function adminGenerate(el) {
    const { categories } = await api('/api/admin/languages');
    const langOpts = state.languages.map(l => `<option value="${l.code}">${h(l.flag)} ${h(l.name_ja)}</option>`).join('');
    el.innerHTML = `
      <section class="card">
        <h3>✨ AIで一般単語をまとめて追加</h3>
        <p class="small muted" style="margin-top:0">カテゴリを指定すると、まだ登録されていない日常単語をAIが追加します（重複はスキップ）。</p>
        <div class="grid-2">
          <div class="field"><label class="label">言語</label><select id="g-lang">${langOpts}</select></div>
          <div class="field"><label class="label">追加する数</label><select id="g-count">${[10, 20, 30, 50].map(n => `<option ${n === 20 ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
        </div>
        <div class="field">
          <label class="label">カテゴリ（既存から選ぶか、新しく入力）</label>
          <input type="text" id="g-cat" list="g-cats" maxlength="50" placeholder="例：乗り物、天気、仕事、病院で使う言葉">
          <datalist id="g-cats">${categories.map(c => `<option value="${h(c)}">`).join('')}</datalist>
        </div>
        <button class="btn primary" id="g-go">AIで追加する</button>
        <div id="g-out" class="mt"></div>
      </section>
      <section class="card">
        <h3>✍️ 一般単語を手動で追加</h3>
        <div class="grid-2">
          <div class="field"><label class="label">言語</label><select id="m-lang">${langOpts}</select></div>
          <div class="field"><label class="label">カテゴリ</label><input type="text" id="m-cat" list="g-cats" maxlength="50"></div>
          <div class="field"><label class="label">日本語 *</label><input type="text" id="m-ja" maxlength="100"></div>
          <div class="field"><label class="label">日本語の読み</label><input type="text" id="m-jar" maxlength="100"></div>
          <div class="field"><label class="label">訳語 *</label><input type="text" id="m-word" maxlength="200"></div>
          <div class="field"><label class="label">読み方（カタカナ）</label><input type="text" id="m-kana" maxlength="200"></div>
        </div>
        <div class="field"><label class="label">ローマ字・ピンイン</label><input type="text" id="m-rom" maxlength="200"></div>
        <button class="btn primary" id="m-go">追加する</button>
      </section>`;
    document.getElementById('g-go').addEventListener('click', async (e) => {
      const out = document.getElementById('g-out');
      const body = { lang: document.getElementById('g-lang').value, category: document.getElementById('g-cat').value.trim(), count: +document.getElementById('g-count').value };
      if (!body.category) { toast('カテゴリを入力してください'); return; }
      e.currentTarget.disabled = true;
      out.innerHTML = loadingHtml('AIが単語を作っています…（30秒ほどかかることがあります）');
      try {
        const r = await api('/api/admin/common-words/generate', { method: 'POST', body });
        out.innerHTML = `<div class="note">✅ ${r.generated}語を生成し、新しく${r.added}語を追加しました。</div>`;
      } catch (err) { out.innerHTML = errorHtml(err.message); }
      finally { e.currentTarget.disabled = false; }
    });
    document.getElementById('m-go').addEventListener('click', async () => {
      const v = id => document.getElementById(id).value.trim();
      const body = { lang: v('m-lang'), category: v('m-cat'), ja: v('m-ja'), ja_reading: v('m-jar'), word: v('m-word'), reading_kana: v('m-kana'), romanization: v('m-rom') };
      try {
        await api('/api/admin/common-words', { method: 'POST', body });
        toast('追加しました');
        ['m-ja', 'm-jar', 'm-word', 'm-kana', 'm-rom'].forEach(id => { document.getElementById(id).value = ''; });
      } catch (e) { toast(e.message); }
    });
  }

  // --- 言語設定 ---
  async function adminLangs(el) {
    const { items } = await api('/api/admin/languages');
    el.innerHTML = `
      <section class="card">
        <h3>🌐 言語の公開設定</h3>
        <p class="small muted" style="margin-top:0">「管理者のみ」をオンにした言語は、一般ユーザーのトップページに表示されません。</p>
        <table class="admin-table">
          <thead><tr><th>言語</th><th>管理者のみ表示</th></tr></thead>
          <tbody>
            ${items.map(l => `
              <tr>
                <td>${h(l.flag)} ${h(l.name_ja)} <span class="muted small lang-text">${h(l.native_name)}</span></td>
                <td><label class="switch"><input type="checkbox" data-lang="${l.code}" ${l.admin_only ? 'checked' : ''}><span></span></label></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </section>`;
    el.querySelectorAll('[data-lang]').forEach(cb => cb.addEventListener('change', async () => {
      try {
        await api(`/api/admin/languages/${cb.dataset.lang}`, { method: 'PATCH', body: { admin_only: cb.checked } });
        await loadLanguages();
        toast(cb.checked ? '管理者のみ表示にしました' : '全員に公開しました');
      } catch (e) { cb.checked = !cb.checked; toast(e.message); }
    }));
  }

  // --- 統計 ---
  async function adminStats(el) {
    const s = await api('/api/admin/stats');
    el.innerHTML = `
      <section class="card">
        <h3>📊 言語ごとの登録数</h3>
        <table class="admin-table">
          <thead><tr><th>言語</th><th>みんなの単語</th><th>一般単語</th><th>メモ</th></tr></thead>
          <tbody>${s.languages.map(l => `<tr><td>${h(l.name_ja)}</td><td>${l.user_words}</td><td>${l.common_words}</td><td>${l.favorites}</td></tr>`).join('')}</tbody>
        </table>
      </section>
      <section class="card">
        <h3>⚙️ その他</h3>
        <table class="admin-table">
          <tr><td>メモを使っている端末数</td><td>${s.favorites.clients}</td></tr>
          <tr><td>お知らせ</td><td>${s.announcements}件</td></tr>
          <tr><td>保存済み翻訳（再利用回数）</td><td>${s.translation_cache.total}件（${s.translation_cache.hits}回）</td></tr>
          <tr><td>保存済み解説（再利用回数）</td><td>${s.explanation_cache.total}件（${s.explanation_cache.hits}回）</td></tr>
          <tr><td>保存済みお手本会話（再利用回数）</td><td>${s.practice_cache ? `${s.practice_cache.total}件（${s.practice_cache.hits}回）` : '-'}</td></tr>
          <tr><td>AIモデル</td><td>${h(s.model)}</td></tr>
        </table>
        <div class="row gap mt">
          <button class="btn ghost sm" data-action="clear-cache" data-type="translation">翻訳の保存データを削除</button>
          <button class="btn ghost sm" data-action="clear-cache" data-type="explanation">解説の保存データを削除</button>
          <button class="btn ghost sm" data-action="clear-cache" data-type="practice">お手本会話の保存データを削除</button>
        </div>
      </section>`;
  }

  actions['clear-cache'] = async (t) => {
    if (!confirm('保存データを削除しますか？（次回からAIで作り直します）')) return;
    try {
      const r = await api(`/api/admin/cache/${t.dataset.type}`, { method: 'DELETE' });
      toast(`${r.deleted}件削除しました`);
      route();
    } catch (e) { toast(e.message); }
  };

  // ============================================================
  //  起動
  // ============================================================
  async function init() {
    setTop();
    $app.innerHTML = loadingHtml();
    try {
      await Promise.all([loadLanguages(), loadAnnouncements()]);
    } catch (e) {
      $app.innerHTML = `${errorHtml(e.message)}<a class="admin-link" href="#/admin">管理者</a>`;
      return;
    }
    route();
  }
  init();
})();
