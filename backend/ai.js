// AI（Claude または OpenAI）を使った翻訳・解説・単語生成・会話練習
// ANTHROPIC_API_KEY（sk-ant-...）があれば Claude、なければ OPENAI_API_KEY で OpenAI を使います。
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY
  || (/^sk-ant-/.test(process.env.OPENAI_API_KEY || '') ? process.env.OPENAI_API_KEY : '');
const OPENAI_KEY = ANTHROPIC_KEY ? '' : (process.env.OPENAI_API_KEY || '');
const PROVIDER = ANTHROPIC_KEY ? 'anthropic' : 'openai';
const MODEL = PROVIDER === 'anthropic'
  ? (process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5')
  : (process.env.OPENAI_MODEL || 'gpt-4o-mini');
const BASE_URL = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const ANTHROPIC_URL = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');

class AiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function s(v, max = 2000) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
function arr(v, max = 10) {
  return Array.isArray(v) ? v.slice(0, max) : [];
}

function isConfigured() {
  return Boolean(ANTHROPIC_KEY || OPENAI_KEY);
}

// AIの返答からJSONを取り出す（```json ... ``` で囲まれていても読めるように）
function parseJSON(text) {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch { /* fallthrough */ }
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a !== -1 && b > a) {
    try { return JSON.parse(t.slice(a, b + 1)); } catch { /* fallthrough */ }
  }
  throw new AiError(502, 'AIの応答を読み取れませんでした');
}

async function post(url, headers, body) {
  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
  } catch (e) {
    throw new AiError(504, 'AIサーバーへの接続に失敗しました');
  }
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    console.error(`[ai] ${PROVIDER} error`, r.status, t.slice(0, 500));
    throw new AiError(502, 'AIの応答でエラーが発生しました');
  }
  return r.json();
}

async function chatJSON(system, user, { maxTokens = 1500 } = {}) {
  if (!isConfigured()) throw new AiError(503, 'サーバーに ANTHROPIC_API_KEY または OPENAI_API_KEY が設定されていません');

  if (PROVIDER === 'anthropic') {
    const data = await post(`${ANTHROPIC_URL}/v1/messages`, {
      'x-api-key': ANTHROPIC_KEY,
      'anthropic-version': '2023-06-01',
    }, {
      model: MODEL,
      max_tokens: maxTokens,
      system: `${system}\nOutput only the JSON object, with no other text and no code fences.`,
      messages: [{ role: 'user', content: user }],
    });
    const text = (data?.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    return parseJSON(text);
  }

  const body = {
    model: MODEL,
    max_completion_tokens: maxTokens,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  };
  // gpt-4 系は temperature を下げて安定させる（推論系モデルは未対応のため付けない）
  if (/^gpt-4/.test(MODEL)) body.temperature = 0.2;
  const data = await post(`${BASE_URL}/chat/completions`, { Authorization: `Bearer ${OPENAI_KEY}` }, body);
  return parseJSON(data?.choices?.[0]?.message?.content || '{}');
}

function romanizationRule(code) {
  switch (code) {
    case 'ne': return 'simple Latin romanization of the Nepali (e.g. "mero nām Taiki ho")';
    case 'ko': return 'Revised Romanization of Korean';
    case 'zh': return 'Hanyu Pinyin with tone marks';
    default: return 'empty string "" (not needed for English)';
  }
}

// ---------- 翻訳 ----------
async function translate(lang, text) {
  const system = `You are a translation engine inside a language-learning app for Japanese speakers.
Translate the user's Japanese text into natural ${lang.prompt_name}.
If the input is not Japanese, still translate its meaning into ${lang.prompt_name}.
Respond ONLY with a JSON object with these keys:
- "translation": the most natural translation
- "reading_kana": how to pronounce the translation, written in Japanese katakana, words separated by spaces
- "romanization": ${romanizationRule(lang.code)}
- "literal": a short literal (word-by-word) gloss in Japanese if it helps learners, otherwise ""
- "notes": one or two short sentences in Japanese about usage, politeness level or nuance, otherwise ""
- "alternatives": up to 2 other natural ways to say it, each {"text","reading_kana","romanization","nuance"} where nuance is short Japanese. Use [] if none.`;
  const out = await chatJSON(system, text, { maxTokens: 900 });
  return {
    translation: s(out.translation, 1000),
    reading_kana: s(out.reading_kana, 1000),
    romanization: s(out.romanization, 1000),
    literal: s(out.literal, 500),
    notes: s(out.notes, 500),
    alternatives: arr(out.alternatives, 2).map(a => ({
      text: s(a?.text, 500),
      reading_kana: s(a?.reading_kana, 500),
      romanization: s(a?.romanization, 500),
      nuance: s(a?.nuance, 200),
    })).filter(a => a.text),
  };
}

// ---------- 解説 ----------
async function explain(lang, topic) {
  const system = `You are a friendly, accurate ${lang.prompt_name} teacher for Japanese learners.
The user gives a study topic (a grammar point, a theme, or a sentence they want explained).
Teach it through several example sentences. All explanations must be written in Japanese.
Respond ONLY with a JSON object:
{
 "title": short Japanese title,
 "summary": 2-3 sentence overview in Japanese,
 "examples": 4-6 items of {"text": sentence in ${lang.prompt_name}, "reading_kana": katakana pronunciation, "romanization": ${romanizationRule(lang.code)}, "ja": Japanese translation, "point": one-line Japanese note on what this example shows},
 "grammar": 2-4 items of {"heading": Japanese, "body": Japanese explanation of the grammar/structure seen in the examples},
 "pronunciation": 1-3 items of {"heading": Japanese, "body": Japanese explanation of pronunciation, stress/accent${lang.code === 'zh' ? ', tones' : ''}${lang.code === 'ko' ? ', sound changes such as liaison' : ''}${lang.code === 'ne' ? ', aspirated/retroflex consonants and vowel length' : ''} relevant to the examples; mark stressed syllables in katakana with 【】 when useful},
 "tips": 2-4 short Japanese study tips or common mistakes for Japanese speakers
}`;
  const out = await chatJSON(system, topic, { maxTokens: 2500 });
  const sec = list => arr(list, 6).map(g => ({ heading: s(g?.heading, 100), body: s(g?.body, 1500) })).filter(g => g.body);
  return {
    title: s(out.title, 100) || topic,
    summary: s(out.summary, 800),
    examples: arr(out.examples, 8).map(e => ({
      text: s(e?.text, 500),
      reading_kana: s(e?.reading_kana, 500),
      romanization: s(e?.romanization, 500),
      ja: s(e?.ja, 500),
      point: s(e?.point, 300),
    })).filter(e => e.text),
    grammar: sec(out.grammar),
    pronunciation: sec(out.pronunciation),
    tips: arr(out.tips, 6).map(t => s(t, 300)).filter(Boolean),
  };
}

// ---------- 一般単語の生成（管理者用） ----------
async function generateCommonWords(lang, category, count, existingJa) {
  const system = `You build a vocabulary list of everyday words for Japanese speakers learning ${lang.prompt_name}.
Respond ONLY with JSON: {"words": [{"ja": Japanese word, "ja_reading": hiragana reading, "word": ${lang.prompt_name} word, "reading_kana": katakana pronunciation, "romanization": ${romanizationRule(lang.code)}}]}
Choose very common, useful words for daily life. Do not include any Japanese word from the exclusion list.`;
  const user = `Category: ${category}
Number of words: ${count}
Exclusion list (already registered): ${existingJa.join('、') || '(none)'}`;
  const out = await chatJSON(system, user, { maxTokens: 4000 });
  return arr(out.words, count).map(w => ({
    ja: s(w?.ja, 100),
    ja_reading: s(w?.ja_reading, 100),
    word: s(w?.word, 200),
    reading_kana: s(w?.reading_kana, 200),
    romanization: s(w?.romanization, 200),
  })).filter(w => w.ja && w.word);
}

// ---------- 練習（疑似会話） ----------
function lineOut(l) {
  return {
    text: s(l?.text, 500),
    reading_kana: s(l?.reading_kana, 500),
    romanization: s(l?.romanization, 500),
    ja: s(l?.ja, 500),
  };
}

async function practiceScript(lang, scene, variant) {
  const system = `You write short, natural dialogues in ${lang.prompt_name} for Japanese speakers learning the language.
Scene: ${scene.situation}
Speaker A: ${scene.roleA}. Speaker B: the learner (${scene.roleB}).
Write 6 to 8 lines alternating A, B, A, B... starting with A (3-4 exchanges). Each line is 1-2 short sentences, beginner to lower-intermediate level, everyday and natural (the way people really talk).
This is variation #${variant + 1}; vary names, details and phrasing from other variations.
Respond ONLY with JSON:
{
 "title": short Japanese title,
 "situation": one Japanese sentence describing the scene,
 "lines": [{"speaker": "A" or "B", "text": ${lang.prompt_name} sentence, "reading_kana": katakana pronunciation, "romanization": ${romanizationRule(lang.code)}, "ja": natural Japanese translation}],
 "key_phrases": 2-4 items of {"text": useful phrase from the dialogue, "reading_kana", "ja": Japanese meaning, "note": short Japanese usage note},
 "culture_note": one or two Japanese sentences about manners/culture relevant to this scene, or ""
}`;
  const out = await chatJSON(system, `Write the dialogue.`, { maxTokens: 2500 });
  const lines = arr(out.lines, 10).map(l => ({ speaker: l?.speaker === 'B' ? 'B' : 'A', ...lineOut(l) })).filter(l => l.text);
  return {
    title: s(out.title, 100) || scene.title,
    situation: s(out.situation, 300) || scene.situation,
    lines,
    key_phrases: arr(out.key_phrases, 5).map(k => ({ ...lineOut(k), note: s(k?.note, 300) })).filter(k => k.text),
    culture_note: s(out.culture_note, 500),
  };
}

async function practiceReply(lang, scene, history, userText, turn, maxTurns) {
  const transcript = history.map(m => `${m.role === 'user' ? 'Learner' : 'Partner'}: ${m.text}`).join('\n');
  const mustEnd = turn >= maxTurns;
  const system = `You are role-playing in a language-learning app. Speak ${lang.prompt_name}.
Scene: ${scene.situation}
You play: ${scene.roleA}. The Japanese learner plays: ${scene.roleB}.
The learner's message may be in ${lang.prompt_name}, in Japanese, or mixed.
Do three things:
1. Evaluate the learner's latest message. "level": "great" (natural and correct), "good" (understandable, small issues) or "fix" (wrong, unnatural, or written in Japanese).
   "corrected": the learner's intended meaning written correctly in ${lang.prompt_name} (same as input if already correct).
   "natural": a more natural way a native speaker would say it in this scene (may equal corrected).
   "comment": 1-2 kind sentences in Japanese explaining mistakes or praising. If the learner wrote Japanese, explain how to say it.
2. Reply in character as ${scene.roleA} with ONE short line (1-2 simple sentences) that continues the conversation naturally.${mustEnd ? ' This is the last exchange: wrap up the conversation politely in this line and set "done": true.' : ` If the conversation has reached a natural ending, close it and set "done": true; otherwise "done": false. (Exchange ${turn} of about ${maxTurns}.)`}
3. Give 2 short example replies the learner could say next${mustEnd ? ' (use [] if done)' : ''}.
Respond ONLY with JSON:
{
 "feedback": {"level": "...", "corrected": "...", "corrected_kana": katakana, "natural": "...", "natural_kana": katakana, "comment": "..."},
 "reply": {"text": ${lang.prompt_name}, "reading_kana": katakana, "romanization": ${romanizationRule(lang.code)}, "ja": Japanese translation},
 "hints": [{"text", "reading_kana", "romanization", "ja"}],
 "done": boolean,
 "summary": when done, 2-3 Japanese sentences: what the learner did well and one thing to practice next; otherwise ""
}`;
  const user = `Conversation so far:\n${transcript || '(none)'}\nLearner (latest): ${userText}`;
  const out = await chatJSON(system, user, { maxTokens: 1500 });
  const fb = out.feedback || {};
  const level = ['great', 'good', 'fix'].includes(fb.level) ? fb.level : 'good';
  const done = Boolean(out.done) || mustEnd;
  return {
    feedback: {
      level,
      corrected: s(fb.corrected, 500),
      corrected_kana: s(fb.corrected_kana, 500),
      natural: s(fb.natural, 500),
      natural_kana: s(fb.natural_kana, 500),
      comment: s(fb.comment, 600),
    },
    reply: lineOut(out.reply),
    hints: done ? [] : arr(out.hints, 3).map(lineOut).filter(h => h.text),
    done,
    summary: done ? s(out.summary, 800) : '',
  };
}

module.exports = { translate, explain, generateCommonWords, practiceScript, practiceReply, AiError, MODEL, PROVIDER, isConfigured };
