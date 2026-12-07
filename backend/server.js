const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const { pool, initDb, categoryOrder } = require('./db');
const ai = require('./ai');
const { CATEGORIES } = require('./seed/commonWords');
const { SCENE_GROUPS, SCENES } = require('./seed/practiceScenes');

const PRACTICE_VARIANTS = 3;   // 1場面あたりのお手本会話のパターン数
const PRACTICE_MAX_TURNS = 4;  // 会話練習の往復数

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ADMIN_SECRET = process.env.ADMIN_SECRET
  || crypto.createHash('sha256').update('kotoba-note:' + ADMIN_PASSWORD).digest('hex');
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12時間

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '100kb' }));

const origins = (process.env.ALLOWED_ORIGINS || '').split(',').map(v => v.trim()).filter(Boolean);
app.use(cors({ origin: origins.length ? origins : true }));

// ---------- helpers ----------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const toInt = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

function makeLimiter(windowMs, max) {
  const hits = new Map();
  setInterval(() => hits.clear(), windowMs).unref();
  return key => {
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    if (n > max) throw new HttpError(429, 'リクエストが多すぎます。少し時間をおいてから試してください。');
  };
}
const aiLimit = makeLimiter(60 * 1000, Number(process.env.AI_RATE_PER_MIN || 30));
const postLimit = makeLimiter(60 * 1000, 20);
const loginLimit = makeLimiter(15 * 60 * 1000, 10);

function hmac(body) {
  return crypto.createHmac('sha256', ADMIN_SECRET).update(body).digest('base64url');
}
function signToken() {
  const body = Buffer.from(JSON.stringify({ role: 'admin', exp: Date.now() + TOKEN_TTL_MS })).toString('base64url');
  return `${body}.${hmac(body)}`;
}
function verifyToken(tok) {
  if (!tok || !ADMIN_PASSWORD) return false;
  const [body, sig] = tok.split('.');
  if (!body || !sig) return false;
  const a = Buffer.from(sig);
  const b = Buffer.from(hmac(body));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.role === 'admin' && p.exp > Date.now();
  } catch {
    return false;
  }
}
function isAdmin(req) {
  const h = req.get('authorization') || '';
  return verifyToken(h.startsWith('Bearer ') ? h.slice(7) : '');
}
function requireAdmin(req, res, next) {
  if (!isAdmin(req)) return next(new HttpError(401, '管理者としてログインしてください'));
  next();
}
function clientIdOf(req) {
  const c = (req.get('x-client-id') || '').trim();
  return /^[A-Za-z0-9-]{8,64}$/.test(c) ? c : null;
}
function requireClient(req) {
  const c = clientIdOf(req);
  if (!c) throw new HttpError(400, '端末IDがありません。ページを再読み込みしてください。');
  return c;
}
async function getLanguage(code, req) {
  const { rows } = await pool.query('SELECT * FROM languages WHERE code = $1', [str(code, 10)]);
  const l = rows[0];
  if (!l) throw new HttpError(404, '言語が見つかりません');
  if (l.admin_only && !isAdmin(req)) throw new HttpError(403, 'この言語は現在公開されていません');
  return l;
}
const likeParam = q => (q ? `%${q.replace(/[\\%_]/g, m => '\\' + m)}%` : null);

// ---------- public ----------
app.get('/', (req, res) => res.json({ app: 'kotoba-note', ok: true }));
app.get('/api/health', wrap(async (req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true, provider: ai.PROVIDER, model: ai.MODEL, ai: ai.isConfigured() });
}));

app.get('/api/languages', wrap(async (req, res) => {
  const admin = isAdmin(req);
  const { rows } = await pool.query(
    `SELECT code, name_ja, native_name, flag, speech_lang, admin_only
       FROM languages WHERE ($1 OR admin_only = FALSE) ORDER BY sort_order, code`, [admin]);
  res.json({ languages: rows, admin });
}));

app.get('/api/announcements', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, title, body, pinned, created_at, updated_at FROM announcements
      ORDER BY pinned DESC, created_at DESC LIMIT 50`);
  res.json({ items: rows });
}));

// 翻訳
app.post('/api/translate', wrap(async (req, res) => {
  const lang = await getLanguage(req.body.lang, req);
  const text = str(req.body.text, 500).replace(/\s+/g, ' ');
  if (!text) throw new HttpError(400, '翻訳する言葉を入力してください');

  const cached = await pool.query(
    'SELECT result FROM translation_cache WHERE lang = $1 AND source_text = $2', [lang.code, text]);
  if (cached.rowCount) {
    pool.query('UPDATE translation_cache SET hits = hits + 1 WHERE lang = $1 AND source_text = $2', [lang.code, text]).catch(() => {});
    return res.json({ ...cached.rows[0].result, source_text: text, cached: true });
  }
  aiLimit(req.ip);
  const result = await ai.translate(lang, text);
  if (result.translation) {
    await pool.query(
      `INSERT INTO translation_cache (lang, source_text, result) VALUES ($1, $2, $3)
       ON CONFLICT (lang, source_text) DO UPDATE SET result = EXCLUDED.result`,
      [lang.code, text, result]);
  }
  res.json({ ...result, source_text: text, cached: false });
}));

// 解説
app.post('/api/explain', wrap(async (req, res) => {
  const lang = await getLanguage(req.body.lang, req);
  const topic = str(req.body.topic, 200).replace(/\s+/g, ' ');
  if (!topic) throw new HttpError(400, '解説してほしいテーマや文章を入力してください');
  const refresh = Boolean(req.body.refresh) && isAdmin(req);

  if (!refresh) {
    const cached = await pool.query(
      'SELECT result FROM explanation_cache WHERE lang = $1 AND topic = $2', [lang.code, topic]);
    if (cached.rowCount) {
      pool.query('UPDATE explanation_cache SET hits = hits + 1 WHERE lang = $1 AND topic = $2', [lang.code, topic]).catch(() => {});
      return res.json({ ...cached.rows[0].result, topic, cached: true });
    }
  }
  aiLimit(req.ip);
  const result = await ai.explain(lang, topic);
  await pool.query(
    `INSERT INTO explanation_cache (lang, topic, result) VALUES ($1, $2, $3)
     ON CONFLICT (lang, topic) DO UPDATE SET result = EXCLUDED.result, created_at = NOW()`,
    [lang.code, topic, result]);
  res.json({ ...result, topic, cached: false });
}));

// 練習（疑似会話）
function resolveScene(body) {
  const key = str(body.scene, 40);
  if (key === 'custom') {
    const topic = str(body.topic, 100).replace(/\s+/g, ' ');
    if (!topic) throw new HttpError(400, '練習したい場面を入力してください');
    return { key: `custom:${topic}`, title: topic, situation: topic, roleA: '会話の相手', roleB: 'あなた', custom: true };
  }
  const scene = SCENES[key];
  if (!scene) throw new HttpError(404, '場面が見つかりません');
  return scene;
}

app.get('/api/practice/scenes', (req, res) => {
  res.json({ groups: SCENE_GROUPS, variants: PRACTICE_VARIANTS, maxTurns: PRACTICE_MAX_TURNS });
});

app.post('/api/practice/script', wrap(async (req, res) => {
  const lang = await getLanguage(req.body.lang, req);
  const scene = resolveScene(req.body);
  const variant = Math.min(Math.max(toInt(req.body.variant, 0), 0), PRACTICE_VARIANTS - 1);
  const refresh = Boolean(req.body.refresh) && isAdmin(req);
  if (!refresh) {
    const c = await pool.query('SELECT result FROM practice_cache WHERE lang = $1 AND scene = $2 AND variant = $3', [lang.code, scene.key, variant]);
    if (c.rowCount) {
      pool.query('UPDATE practice_cache SET hits = hits + 1 WHERE lang = $1 AND scene = $2 AND variant = $3', [lang.code, scene.key, variant]).catch(() => {});
      return res.json({ ...c.rows[0].result, scene: { key: req.body.scene, title: scene.title, roleA: scene.roleA, roleB: scene.roleB }, variant, cached: true });
    }
  }
  aiLimit(req.ip);
  const result = await ai.practiceScript(lang, scene, variant);
  if (result.lines.length < 2) throw new HttpError(502, '会話を作れませんでした。もう一度お試しください。');
  await pool.query(
    `INSERT INTO practice_cache (lang, scene, variant, result) VALUES ($1,$2,$3,$4)
     ON CONFLICT (lang, scene, variant) DO UPDATE SET result = EXCLUDED.result, created_at = NOW()`,
    [lang.code, scene.key, variant, result]);
  res.json({ ...result, scene: { key: req.body.scene, title: scene.title, roleA: scene.roleA, roleB: scene.roleB }, variant, cached: false });
}));

app.post('/api/practice/reply', wrap(async (req, res) => {
  const lang = await getLanguage(req.body.lang, req);
  const scene = resolveScene(req.body);
  const text = str(req.body.text, 300);
  if (!text) throw new HttpError(400, '返答を入力してください');
  const history = (Array.isArray(req.body.history) ? req.body.history : []).slice(-16)
    .map(m => ({ role: m && m.role === 'user' ? 'user' : 'partner', text: str(m && m.text, 300) }))
    .filter(m => m.text);
  const turn = history.filter(m => m.role === 'user').length + 1;
  aiLimit(req.ip);
  const result = await ai.practiceReply(lang, scene, history, text, turn, PRACTICE_MAX_TURNS);
  res.json({ ...result, turn, maxTurns: PRACTICE_MAX_TURNS });
}));

// 単語帳
app.get('/api/words', wrap(async (req, res) => {
  const lang = await getLanguage(req.query.lang, req);
  const scope = req.query.scope === 'common' ? 'common' : 'user';
  const like = likeParam(str(req.query.q, 100));
  const limit = Math.min(Math.max(toInt(req.query.limit, 50), 1), 300);
  const offset = Math.max(toInt(req.query.offset, 0), 0);

  if (scope === 'user') {
    const cid = clientIdOf(req);
    const { rows } = await pool.query(
      `SELECT id, ja, ja_reading, word, reading_kana, romanization, note, nickname, created_at,
              COALESCE(client_id = $2, FALSE) AS is_mine
         FROM user_words
        WHERE lang = $1
          AND ($3::text IS NULL OR ja ILIKE $3 OR ja_reading ILIKE $3 OR word ILIKE $3 OR romanization ILIKE $3 OR reading_kana ILIKE $3)
        ORDER BY created_at DESC, id DESC
        LIMIT $4 OFFSET $5`,
      [lang.code, cid, like, limit, offset]);
    return res.json({ items: rows, hasMore: rows.length === limit });
  }

  const category = str(req.query.category, 50) || null;
  const { rows } = await pool.query(
    `SELECT id, category, ja, ja_reading, word, reading_kana, romanization
       FROM common_words
      WHERE lang = $1
        AND ($2::text IS NULL OR category = $2)
        AND ($3::text IS NULL OR ja ILIKE $3 OR ja_reading ILIKE $3 OR word ILIKE $3 OR romanization ILIKE $3 OR reading_kana ILIKE $3)
      ORDER BY category_order, category, sort_order, id
      LIMIT $4 OFFSET $5`,
    [lang.code, category, like, limit, offset]);
  res.json({ items: rows, hasMore: rows.length === limit });
}));

app.get('/api/words/categories', wrap(async (req, res) => {
  const lang = await getLanguage(req.query.lang, req);
  const { rows } = await pool.query(
    `SELECT category, COUNT(*)::int AS count FROM common_words WHERE lang = $1
      GROUP BY category ORDER BY MIN(category_order), category`, [lang.code]);
  res.json({ items: rows });
}));

app.post('/api/words', wrap(async (req, res) => {
  const lang = await getLanguage(req.body.lang, req);
  const cid = requireClient(req);
  postLimit(req.ip);
  const w = {
    ja: str(req.body.ja, 100),
    ja_reading: str(req.body.ja_reading, 100),
    word: str(req.body.word, 200),
    reading_kana: str(req.body.reading_kana, 200),
    romanization: str(req.body.romanization, 200),
    note: str(req.body.note, 300),
    nickname: str(req.body.nickname, 30),
  };
  if (!w.ja || !w.word) throw new HttpError(400, '日本語と意味（訳語）は必須です');
  const { rows } = await pool.query(
    `INSERT INTO user_words (lang, ja, ja_reading, word, reading_kana, romanization, note, nickname, client_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (lang, ja, word) DO NOTHING
     RETURNING id, ja, ja_reading, word, reading_kana, romanization, note, nickname, created_at, TRUE AS is_mine`,
    [lang.code, w.ja, w.ja_reading, w.word, w.reading_kana, w.romanization, w.note, w.nickname, cid]);
  if (!rows.length) throw new HttpError(409, 'この単語はすでに登録されています');
  res.status(201).json(rows[0]);
}));

// 自分が登録した単語は本人も削除できる（管理者は全て削除可）
app.delete('/api/words/:id', wrap(async (req, res) => {
  const id = toInt(req.params.id, 0);
  let r;
  if (isAdmin(req)) {
    r = await pool.query('DELETE FROM user_words WHERE id = $1', [id]);
  } else {
    const cid = requireClient(req);
    r = await pool.query('DELETE FROM user_words WHERE id = $1 AND client_id = $2', [id, cid]);
  }
  if (!r.rowCount) throw new HttpError(404, '削除できる単語が見つかりません');
  res.json({ ok: true });
}));

// お気に入り（メモ）— 端末ごと
app.get('/api/favorites', wrap(async (req, res) => {
  const cid = requireClient(req);
  const lang = str(req.query.lang, 10) || null;
  const { rows } = await pool.query(
    `SELECT f.id, f.lang, f.kind, f.source_text, f.target_text, f.reading_kana, f.romanization, f.note, f.created_at
       FROM favorites f JOIN languages l ON l.code = f.lang
      WHERE f.client_id = $1 AND ($2::text IS NULL OR f.lang = $2) AND ($3 OR l.admin_only = FALSE)
      ORDER BY f.created_at DESC LIMIT 1000`,
    [cid, lang, isAdmin(req)]);
  res.json({ items: rows });
}));

app.post('/api/favorites', wrap(async (req, res) => {
  const cid = requireClient(req);
  const lang = await getLanguage(req.body.lang, req);
  const kinds = ['translation', 'user_word', 'common_word', 'explanation', 'practice'];
  const kind = kinds.includes(req.body.kind) ? req.body.kind : 'translation';
  const f = {
    source_text: str(req.body.source_text, 500),
    target_text: str(req.body.target_text, 1000),
    reading_kana: str(req.body.reading_kana, 1000),
    romanization: str(req.body.romanization, 1000),
    note: str(req.body.note, 1000),
  };
  if (!f.target_text) throw new HttpError(400, 'お気に入りに登録する内容がありません');
  const { rows } = await pool.query(
    `INSERT INTO favorites (client_id, lang, kind, source_text, target_text, reading_kana, romanization, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (client_id, lang, source_text, target_text) DO UPDATE SET kind = favorites.kind
     RETURNING id, lang, kind, source_text, target_text, reading_kana, romanization, note, created_at`,
    [cid, lang.code, kind, f.source_text, f.target_text, f.reading_kana, f.romanization, f.note]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/favorites/:id', wrap(async (req, res) => {
  const cid = requireClient(req);
  const { rows } = await pool.query(
    `UPDATE favorites SET note = $3 WHERE id = $1 AND client_id = $2
     RETURNING id, lang, kind, source_text, target_text, reading_kana, romanization, note, created_at`,
    [toInt(req.params.id, 0), cid, str(req.body.note, 1000)]);
  if (!rows.length) throw new HttpError(404, 'メモが見つかりません');
  res.json(rows[0]);
}));

app.delete('/api/favorites/:id', wrap(async (req, res) => {
  const cid = requireClient(req);
  await pool.query('DELETE FROM favorites WHERE id = $1 AND client_id = $2', [toInt(req.params.id, 0), cid]);
  res.json({ ok: true });
}));

// ---------- admin ----------
app.post('/api/admin/login', wrap(async (req, res) => {
  loginLimit(req.ip);
  if (!ADMIN_PASSWORD) throw new HttpError(503, 'サーバーに ADMIN_PASSWORD が設定されていません');
  const pw = typeof req.body.password === 'string' ? req.body.password : '';
  const a = crypto.createHash('sha256').update(pw).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  if (!crypto.timingSafeEqual(a, b)) throw new HttpError(401, 'パスワードが違います');
  res.json({ token: signToken(), expiresIn: TOKEN_TTL_MS });
}));

app.get('/api/admin/verify', requireAdmin, (req, res) => res.json({ ok: true }));

app.get('/api/admin/stats', requireAdmin, wrap(async (req, res) => {
  const [langs, fav, ann, tc, ec, pc] = await Promise.all([
    pool.query(`SELECT l.code, l.name_ja,
                  (SELECT COUNT(*)::int FROM user_words u WHERE u.lang = l.code) AS user_words,
                  (SELECT COUNT(*)::int FROM common_words c WHERE c.lang = l.code) AS common_words,
                  (SELECT COUNT(*)::int FROM favorites f WHERE f.lang = l.code) AS favorites
                FROM languages l ORDER BY l.sort_order`),
    pool.query('SELECT COUNT(*)::int AS total, COUNT(DISTINCT client_id)::int AS clients FROM favorites'),
    pool.query('SELECT COUNT(*)::int AS total FROM announcements'),
    pool.query('SELECT COUNT(*)::int AS total, COALESCE(SUM(hits),0)::int AS hits FROM translation_cache'),
    pool.query('SELECT COUNT(*)::int AS total, COALESCE(SUM(hits),0)::int AS hits FROM explanation_cache'),
    pool.query('SELECT COUNT(*)::int AS total, COALESCE(SUM(hits),0)::int AS hits FROM practice_cache'),
  ]);
  res.json({
    languages: langs.rows,
    favorites: fav.rows[0],
    announcements: ann.rows[0].total,
    translation_cache: tc.rows[0],
    explanation_cache: ec.rows[0],
    practice_cache: pc.rows[0],
    model: `${ai.PROVIDER} / ${ai.MODEL}`,
  });
}));

app.post('/api/admin/announcements', requireAdmin, wrap(async (req, res) => {
  const title = str(req.body.title, 100);
  const body = str(req.body.body, 3000);
  if (!title) throw new HttpError(400, 'タイトルを入力してください');
  const { rows } = await pool.query(
    'INSERT INTO announcements (title, body, pinned) VALUES ($1,$2,$3) RETURNING *',
    [title, body, Boolean(req.body.pinned)]);
  res.status(201).json(rows[0]);
}));

app.put('/api/admin/announcements/:id', requireAdmin, wrap(async (req, res) => {
  const title = str(req.body.title, 100);
  if (!title) throw new HttpError(400, 'タイトルを入力してください');
  const { rows } = await pool.query(
    `UPDATE announcements SET title = $2, body = $3, pinned = $4, updated_at = NOW()
      WHERE id = $1 RETURNING *`,
    [toInt(req.params.id, 0), title, str(req.body.body, 3000), Boolean(req.body.pinned)]);
  if (!rows.length) throw new HttpError(404, 'お知らせが見つかりません');
  res.json(rows[0]);
}));

app.delete('/api/admin/announcements/:id', requireAdmin, wrap(async (req, res) => {
  await pool.query('DELETE FROM announcements WHERE id = $1', [toInt(req.params.id, 0)]);
  res.json({ ok: true });
}));

app.delete('/api/admin/common-words/:id', requireAdmin, wrap(async (req, res) => {
  const r = await pool.query('DELETE FROM common_words WHERE id = $1', [toInt(req.params.id, 0)]);
  if (!r.rowCount) throw new HttpError(404, '単語が見つかりません');
  res.json({ ok: true });
}));

app.post('/api/admin/common-words', requireAdmin, wrap(async (req, res) => {
  const lang = await getLanguage(req.body.lang, req);
  const category = str(req.body.category, 50) || 'その他';
  const w = {
    ja: str(req.body.ja, 100), ja_reading: str(req.body.ja_reading, 100), word: str(req.body.word, 200),
    reading_kana: str(req.body.reading_kana, 200), romanization: str(req.body.romanization, 200),
  };
  if (!w.ja || !w.word) throw new HttpError(400, '日本語と訳語は必須です');
  const { rows } = await pool.query(
    `INSERT INTO common_words (lang, category, category_order, ja, ja_reading, word, reading_kana, romanization, sort_order)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
       (SELECT COALESCE(MAX(sort_order),0)+1 FROM common_words WHERE lang = $1))
     ON CONFLICT (lang, ja) DO UPDATE SET word = EXCLUDED.word, reading_kana = EXCLUDED.reading_kana,
       romanization = EXCLUDED.romanization, ja_reading = EXCLUDED.ja_reading, category = EXCLUDED.category,
       category_order = EXCLUDED.category_order
     RETURNING *`,
    [lang.code, category, categoryOrder(category), w.ja, w.ja_reading, w.word, w.reading_kana, w.romanization]);
  res.status(201).json(rows[0]);
}));

app.post('/api/admin/common-words/generate', requireAdmin, wrap(async (req, res) => {
  const lang = await getLanguage(req.body.lang, req);
  const category = str(req.body.category, 50);
  if (!category) throw new HttpError(400, 'カテゴリを指定してください');
  const count = Math.min(Math.max(toInt(req.body.count, 20), 5), 50);
  const existing = await pool.query('SELECT ja FROM common_words WHERE lang = $1 ORDER BY id DESC LIMIT 400', [lang.code]);
  const words = await ai.generateCommonWords(lang, category, count, existing.rows.map(r => r.ja));
  const max = await pool.query('SELECT COALESCE(MAX(sort_order),0)::int AS m FROM common_words WHERE lang = $1', [lang.code]);
  let order = max.rows[0].m;
  let added = 0;
  for (const w of words) {
    const r = await pool.query(
      `INSERT INTO common_words (lang, category, category_order, ja, ja_reading, word, reading_kana, romanization, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (lang, ja) DO NOTHING`,
      [lang.code, category, categoryOrder(category), w.ja, w.ja_reading, w.word, w.reading_kana, w.romanization, ++order]);
    added += r.rowCount;
  }
  res.json({ generated: words.length, added });
}));

app.get('/api/admin/languages', requireAdmin, wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT code, name_ja, native_name, flag, admin_only FROM languages ORDER BY sort_order');
  res.json({ items: rows, categories: CATEGORIES });
}));

app.patch('/api/admin/languages/:code', requireAdmin, wrap(async (req, res) => {
  const { rows } = await pool.query(
    'UPDATE languages SET admin_only = $2 WHERE code = $1 RETURNING code, name_ja, admin_only',
    [str(req.params.code, 10), Boolean(req.body.admin_only)]);
  if (!rows.length) throw new HttpError(404, '言語が見つかりません');
  res.json(rows[0]);
}));

app.delete('/api/admin/cache/:type', requireAdmin, wrap(async (req, res) => {
  const table = { explanation: 'explanation_cache', translation: 'translation_cache', practice: 'practice_cache' }[req.params.type] || null;
  if (!table) throw new HttpError(400, '不正な指定です');
  const r = await pool.query(`DELETE FROM ${table}`);
  res.json({ deleted: r.rowCount });
}));

// ---------- errors ----------
app.use((req, res) => res.status(404).json({ error: 'Not Found' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 && !err.status ? 'サーバーエラーが発生しました' : err.message });
});

initDb()
  .then(() => app.listen(PORT, () => console.log(`kotoba-note API listening on :${PORT}`)))
  .catch(e => { console.error('DB init failed', e); process.exit(1); });
