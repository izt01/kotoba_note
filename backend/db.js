const { Pool } = require('pg');
const { CATEGORIES, wordsFor, SEED_LANGS } = require('./seed/commonWords');

function sslOption(url) {
  if (process.env.DB_SSL === 'true') return { rejectUnauthorized: false };
  if (process.env.DB_SSL === 'false') return false;
  if (!url) return false;
  // Railway の内部ネットワーク / ローカルは SSL なし、公開URL（proxy）は SSL あり
  if (/localhost|127\.0\.0\.1|\.railway\.internal/.test(url)) return false;
  return { rejectUnauthorized: false };
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: sslOption(process.env.DATABASE_URL),
  max: 10,
});

const LANGUAGES = [
  { code: 'en', name_ja: '英語', native_name: 'English', flag: '🇺🇸', speech_lang: 'en-US', prompt_name: 'English', admin_only: false, sort_order: 1 },
  { code: 'ne', name_ja: 'ネパール語', native_name: 'नेपाली', flag: '🇳🇵', speech_lang: 'ne-NP', prompt_name: 'Nepali (written in Devanagari script)', admin_only: false, sort_order: 2 },
  { code: 'ko', name_ja: '韓国語', native_name: '한국어', flag: '🇰🇷', speech_lang: 'ko-KR', prompt_name: 'Korean (Hangul)', admin_only: true, sort_order: 3 },
  { code: 'zh', name_ja: '中国語', native_name: '中文', flag: '🇨🇳', speech_lang: 'zh-CN', prompt_name: 'Mandarin Chinese (Simplified characters)', admin_only: true, sort_order: 4 },
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS languages (
  code TEXT PRIMARY KEY,
  name_ja TEXT NOT NULL,
  native_name TEXT NOT NULL,
  flag TEXT,
  speech_lang TEXT,
  prompt_name TEXT NOT NULL,
  admin_only BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS user_words (
  id SERIAL PRIMARY KEY,
  lang TEXT NOT NULL REFERENCES languages(code) ON DELETE CASCADE,
  ja TEXT NOT NULL,
  ja_reading TEXT NOT NULL DEFAULT '',
  word TEXT NOT NULL,
  reading_kana TEXT NOT NULL DEFAULT '',
  romanization TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  nickname TEXT NOT NULL DEFAULT '',
  client_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS user_words_uniq ON user_words(lang, ja, word);
CREATE INDEX IF NOT EXISTS user_words_lang_created ON user_words(lang, created_at DESC);

CREATE TABLE IF NOT EXISTS common_words (
  id SERIAL PRIMARY KEY,
  lang TEXT NOT NULL REFERENCES languages(code) ON DELETE CASCADE,
  category TEXT NOT NULL,
  category_order INT NOT NULL DEFAULT 999,
  ja TEXT NOT NULL,
  ja_reading TEXT NOT NULL DEFAULT '',
  word TEXT NOT NULL,
  reading_kana TEXT NOT NULL DEFAULT '',
  romanization TEXT NOT NULL DEFAULT '',
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (lang, ja)
);

CREATE TABLE IF NOT EXISTS favorites (
  id SERIAL PRIMARY KEY,
  client_id TEXT NOT NULL,
  lang TEXT NOT NULL REFERENCES languages(code) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  source_text TEXT NOT NULL DEFAULT '',
  target_text TEXT NOT NULL,
  reading_kana TEXT NOT NULL DEFAULT '',
  romanization TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (client_id, lang, source_text, target_text)
);
CREATE INDEX IF NOT EXISTS favorites_client ON favorites(client_id, created_at DESC);

CREATE TABLE IF NOT EXISTS announcements (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS translation_cache (
  lang TEXT NOT NULL,
  source_text TEXT NOT NULL,
  result JSONB NOT NULL,
  hits INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (lang, source_text)
);

CREATE TABLE IF NOT EXISTS practice_cache (
  lang TEXT NOT NULL,
  scene TEXT NOT NULL,
  variant INT NOT NULL DEFAULT 0,
  result JSONB NOT NULL,
  hits INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (lang, scene, variant)
);

CREATE TABLE IF NOT EXISTS explanation_cache (
  lang TEXT NOT NULL,
  topic TEXT NOT NULL,
  result JSONB NOT NULL,
  hits INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (lang, topic)
);
`;

function categoryOrder(cat) {
  const i = CATEGORIES.indexOf(cat);
  return i === -1 ? 999 : i;
}

async function initDb() {
  await pool.query(SCHEMA);

  for (const l of LANGUAGES) {
    // 既存の言語設定（admin_only の切り替え等）は上書きしない
    await pool.query(
      `INSERT INTO languages (code, name_ja, native_name, flag, speech_lang, prompt_name, admin_only, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (code) DO NOTHING`,
      [l.code, l.name_ja, l.native_name, l.flag, l.speech_lang, l.prompt_name, l.admin_only, l.sort_order]
    );
  }

  // 一般単語の初期投入（1回だけ。管理者が削除した単語が復活しないようにフラグ管理）
  const seeded = await pool.query(`SELECT 1 FROM app_meta WHERE key = 'seed_common_v1'`);
  if (!seeded.rowCount) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const lang of SEED_LANGS) {
        for (const w of wordsFor(lang)) {
          await client.query(
            `INSERT INTO common_words (lang, category, category_order, ja, ja_reading, word, reading_kana, romanization, sort_order)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (lang, ja) DO NOTHING`,
            [lang, w.category, categoryOrder(w.category), w.ja, w.ja_reading, w.word, w.reading_kana, w.romanization, w.sort_order]
          );
        }
      }
      await client.query(`INSERT INTO app_meta (key, value) VALUES ('seed_common_v1', NOW()::text)`);
      await client.query('COMMIT');
      console.log('[db] common words seeded');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}

module.exports = { pool, initDb, categoryOrder };
