// 練習（疑似会話）の場面一覧
// A = 相手（AIが演じる）、B = あなた（学習者）
const SCENE_GROUPS = [
  {
    group: 'あいさつ',
    scenes: [
      { key: 'greet_neighbor', icon: '🌅', title: '朝、近所の人とあいさつ', situation: '朝、家の前で近所の人に会い、あいさつと天気の話をする', roleA: '近所の人', roleB: 'あなた' },
      { key: 'self_intro', icon: '🤝', title: '初対面で自己紹介', situation: 'パーティーで初めて会った人と名前・出身・仕事を紹介し合う', roleA: '初めて会う人', roleB: 'あなた' },
      { key: 'long_time', icon: '😊', title: '久しぶりに会った友達', situation: '街で久しぶりに友達に会い、近況をたずね合う', roleA: '友達', roleB: 'あなた' },
    ],
  },
  {
    group: '学校',
    scenes: [
      { key: 'school_lunch', icon: '🍙', title: '友達とお昼ごはん', situation: '学校の休み時間に、友達とお昼に何を食べるか話す', roleA: 'クラスメイト', roleB: 'あなた' },
      { key: 'school_homework', icon: '📓', title: '宿題について聞く', situation: 'クラスメイトに、宿題の内容と締め切りを聞く', roleA: 'クラスメイト', roleB: 'あなた' },
      { key: 'school_teacher', icon: '🧑‍🏫', title: '先生に質問する', situation: '授業のあと、わからなかったところを先生に質問する', roleA: '先生', roleB: '生徒（あなた）' },
    ],
  },
  {
    group: '職場',
    scenes: [
      { key: 'work_morning', icon: '☕', title: '同僚と朝のあいさつ', situation: '職場で同僚と朝のあいさつをし、今日の予定を話す', roleA: '同僚', roleB: 'あなた' },
      { key: 'work_ask', icon: '🙋', title: '先輩に仕事を教えてもらう', situation: '新しい仕事のやり方がわからず、先輩に教えてもらう', roleA: '先輩', roleB: '新人（あなた）' },
      { key: 'work_lunch', icon: '🍜', title: '同僚をランチに誘う', situation: '昼休み前に、同僚をランチに誘ってお店を決める', roleA: '同僚', roleB: 'あなた' },
      { key: 'work_leave', icon: '🏥', title: '上司に早退をお願いする', situation: '体調が悪いので、上司に早退してもよいかていねいにお願いする', roleA: '上司', roleB: '部下（あなた）' },
    ],
  },
  {
    group: '日常生活',
    scenes: [
      { key: 'shop', icon: '🛍', title: 'お店で買い物', situation: 'お店で服のサイズや値段をたずねて買う', roleA: '店員', roleB: 'お客さん（あなた）' },
      { key: 'restaurant', icon: '🍽', title: 'レストランで注文', situation: 'レストランで料理と飲み物を注文する', roleA: '店員', roleB: 'お客さん（あなた）' },
      { key: 'station', icon: '🚉', title: '駅で道をたずねる', situation: '駅の近くで、目的地への行き方を通りの人にたずねる', roleA: '通りの人', roleB: 'あなた' },
      { key: 'hospital', icon: '🩺', title: '病院の受付', situation: '病院の受付で、症状を伝えて受付をする', roleA: '受付の人', roleB: '患者（あなた）' },
      { key: 'weekend', icon: '🎉', title: '週末の予定を話す', situation: '友達と週末に何をするか相談して、待ち合わせを決める', roleA: '友達', roleB: 'あなた' },
      { key: 'phone', icon: '📞', title: '電話で約束を決める', situation: '電話で友達と会う日と時間を決める', roleA: '友達', roleB: 'あなた' },
    ],
  },
];

const SCENES = Object.fromEntries(SCENE_GROUPS.flatMap(g => g.scenes.map(s => [s.key, { ...s, group: g.group }])));

module.exports = { SCENE_GROUPS, SCENES };
