'use strict';

// Quiz Telegram Médin'Immersion : l'abonné écrit sa réponse au bot, puis reçoit la correction.
//
// Variable Render obligatoire : TELEGRAM_BOT_TOKEN
//
// Publier un quiz (réservé aux admins du canal) : envoyer au bot, en privé, une vidéo
// ou une image avec cette légende :
//     /publier المَطْبَخُ = la cuisine, cuisine
//     (puis, facultatif, le texte de la publication sur les lignes suivantes)
// La première réponse est celle affichée à l'abonné, les suivantes sont aussi acceptées.

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const fetch = require('node-fetch');

const CHANNEL = process.env.TELEGRAM_CHANNEL || '@medinimmersion';
const WEBHOOK_PATH = '/api/telegram/webhook';

const DEFAULT_TEXT = [
  "Alors, tu connais vraiment l'arabe ou tu fais semblant ? 🤔",
  'Que signifie ce mot ?',
  'Écris ta réponse avec le bouton ci-dessous 👇',
  "Apprends l'arabe et le Coran en ligne : www.medinimmersion.com",
].join('\n');

// ─── CORRECTION ──────────────────────────────────────────────
const FILLERS = new Set([
  'c', 'est', 'cest', 'ca', 'la', 'le', 'les', 'l', 'un', 'une', 'des', 'du', 'de', 'd',
  'je', 'pense', 'crois', 'que', 'veut', 'dire', 'signifie', 'il', 's', 'agit',
]);

function normalize(s) {
  const base = String(s || '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  const kept = base.split(' ').filter(w => !FILLERS.has(w));
  return (kept.length ? kept.join(' ') : base).replace(/ /g, '');
}

// Distance d'édition (une inversion de deux lettres compte pour une seule faute).
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

// 'juste' | 'presque' (petite faute) | 'faux'
function grade(answer, accepted) {
  const given = normalize(answer);
  if (!given) return 'faux';
  const expected = accepted.map(normalize).filter(Boolean);
  if (expected.includes(given)) return 'juste';
  const close = expected.some(e => {
    const tolerance = e.length <= 3 ? 0 : e.length <= 7 ? 1 : 2;
    return distance(given, e) <= tolerance;
  });
  return close ? 'presque' : 'faux';
}

// Légende « /publier MOT = réponse1, réponse2 » suivie du texte facultatif.
function parsePublish(caption) {
  const lines = String(caption || '').split('\n');
  const m = lines[0].match(/^\/publier(?:@\w+)?\s+(.+?)\s*=\s*(.+)$/i);
  if (!m) return null;
  const answers = m[2].split(/[,،;]/).map(a => a.trim()).filter(Boolean);
  if (!answers.length) return null;

  // On retire la réponse et l'invitation à commenter si le texte vient de TikTok.
  const body = lines.slice(1)
    .filter(l => !/r[ée]ponse\s*:/i.test(l) && !/r[ée]ponse dans la l[ée]gende/i.test(l))
    .map(l => l.replace(/r[ée]ponds? en commentaire/i, 'Écris ta réponse avec le bouton ci-dessous'))
    .join('\n')
    .trim();

  return { word: m[1].trim(), answers, text: body || DEFAULT_TEXT };
}

// Texte envoyé dans WhatsApp : la légende du quiz, avec le lien du post Telegram à la place de « bouton ci-dessous ».
function buildShareText(text, link) {
  const lines = String(text || '').split('\n');
  const i = lines.findIndex(l => /bouton ci-dessous/i.test(l));
  if (i >= 0) {
    if (link) lines.splice(i, 1, `Écris ta réponse ici 👇\n${link}`);
    else lines.splice(i, 1);
  } else if (link) {
    lines.push('', `Écris ta réponse ici 👇`, link);
  }
  return lines.join('\n').trim();
}

module.exports = (pool) => {
  const router = express.Router();
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.log('[telegram-quiz] TELEGRAM_BOT_TOKEN absent : quiz désactivé');
    return router;
  }

  const secret = crypto.createHash('sha256').update('webhook:' + token).digest('hex');
  let botUsername = 'medinimmersion_ecole_bot';

  // Le jeton ne doit jamais apparaître dans les journaux.
  const logError = (where, err) =>
    console.error(`[telegram-quiz] ${where}:`, String(err && err.message || err).split(token).join('***'));

  async function api(method, body) {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      timeout: 15000,
    });
    const data = await res.json();
    if (!data.ok) throw new Error(`${method} : ${data.description}`);
    return data.result;
  }

  const send = (chatId, text, extra) => api('sendMessage', { chat_id: chatId, text, ...extra });

  let tables = null;
  function ensureTables() {
    if (!tables) {
      tables = (async () => {
        await pool.query(`CREATE TABLE IF NOT EXISTS telegram_quiz (
          id SERIAL PRIMARY KEY,
          word TEXT NOT NULL,
          answers TEXT NOT NULL,
          post_text TEXT NOT NULL,
          media_type TEXT NOT NULL,
          file_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft',
          created_at TIMESTAMP DEFAULT NOW()
        )`);
        await pool.query(`CREATE TABLE IF NOT EXISTS telegram_quiz_pending (
          user_id TEXT PRIMARY KEY,
          quiz_id INTEGER NOT NULL
        )`);
        await pool.query(`CREATE TABLE IF NOT EXISTS telegram_quiz_queue (
          slot TEXT PRIMARY KEY,
          quiz_id INTEGER,
          published_at TIMESTAMP DEFAULT NOW()
        )`);
      })().catch(err => { tables = null; throw err; });
    }
    return tables;
  }

  async function canPublish(userId) {
    const member = await api('getChatMember', { chat_id: CHANNEL, user_id: userId });
    return member.status === 'creator' ||
      (member.status === 'administrator' && member.can_post_messages === true);
  }

  // Partage WhatsApp en un clic. WhatsApp n'autorise aucun envoi automatique vers un groupe :
  // après chaque publication, le téléphone du gérant reçoit une notification (ntfy) ; un appui ouvre
  // WhatsApp avec le message déjà écrit (texte + lien du post Telegram). Il choisit le groupe et envoie.
  function postLink(messageId) {
    const name = CHANNEL.replace(/^@/, '');
    if (!/^[A-Za-z][A-Za-z0-9_]{3,}$/.test(name)) return '';
    return messageId ? `https://t.me/${name}/${messageId}` : `https://t.me/${name}`;
  }

  async function notifyWhatsappShare(text, messageId) {
    const topic = process.env.NTFY_TOPIC;
    if (!topic) return;
    try {
      const link = postLink(messageId);
      const shareText = buildShareText(text, link);
      const url = 'https://wa.me/?text=' + encodeURIComponent(shareText);
      const res = await fetch('https://ntfy.sh/' + encodeURIComponent(topic), {
        method: 'POST',
        headers: {
          Title: 'Quiz publie sur Telegram',
          Priority: 'high',
          Tags: 'speech_balloon',
          Click: url,
          Actions: `view, Partager sur WhatsApp, ${url}`,
        },
        body: 'Appuie pour l\'envoyer dans ton groupe WhatsApp (choisis le groupe, puis Envoyer).',
        timeout: 5000,
      });
      if (!res.ok) console.error('[telegram-quiz] ntfy partage WhatsApp : HTTP', res.status);
      else console.log('[telegram-quiz] notification de partage WhatsApp envoyée ✓');
    } catch (err) {
      // Le nom du canal ntfy est secret : on le masque s'il apparaît dans le message d'erreur.
      const hidden = String(err && err.message).split(topic).join('***').split(encodeURIComponent(topic)).join('***');
      console.error('[telegram-quiz] notification de partage WhatsApp : ' + hidden);
    }
  }

  function sendQuiz(chatId, quiz, replyMarkup) {
    const method = quiz.media_type === 'video' ? 'sendVideo' : 'sendPhoto';
    return api(method, {
      chat_id: chatId,
      [quiz.media_type]: quiz.file_id,
      caption: quiz.post_text,
      reply_markup: replyMarkup,
    });
  }

  // Un admin envoie une vidéo ou une image : on lui montre l'aperçu avant publication.
  async function prepare(msg) {
    const chatId = msg.chat.id;
    if (!(await canPublish(msg.from.id))) return send(chatId, 'La publication est réservée à Médin\'Immersion.');

    const media = msg.video
      ? { type: 'video', id: msg.video.file_id }
      : msg.photo ? { type: 'photo', id: msg.photo[msg.photo.length - 1].file_id } : null;
    const parsed = parsePublish(msg.caption || msg.text);
    if (!media || !parsed) {
      return send(chatId,
        'Envoie la vidéo ou l\'image (pas « comme fichier ») avec cette légende :\n\n' +
        '/publier المَطْبَخُ = la cuisine, cuisine\n\n' +
        'Tu peux ajouter ton texte sur les lignes suivantes.');
    }
    if (parsed.text.length > 1024) return send(chatId, 'Le texte est trop long (1024 caractères maximum).');

    const r = await pool.query(
      `INSERT INTO telegram_quiz (word, answers, post_text, media_type, file_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [parsed.word, JSON.stringify(parsed.answers), parsed.text, media.type, media.id]);
    const quiz = r.rows[0];

    await sendQuiz(chatId, quiz);
    return send(chatId,
      `Aperçu ci-dessus (rien n'est publié).\nMot : ${quiz.word}\nRéponses acceptées : ${parsed.answers.join(', ')}`,
      { reply_markup: { inline_keyboard: [[
        { text: '✅ Publier', callback_data: `pub:${quiz.id}` },
        { text: '✖ Annuler', callback_data: `del:${quiz.id}` },
      ]] } });
  }

  async function onButton(cb) {
    const m = String(cb.data || '').match(/^(pub|del):(\d+)$/);
    await api('answerCallbackQuery', { callback_query_id: cb.id }).catch(e => logError('bouton', e));
    if (!m || !cb.message || !(await canPublish(cb.from.id))) return;
    const chatId = cb.message.chat.id;
    const id = Number(m[2]);

    if (m[1] === 'del') {
      const r = await pool.query(`DELETE FROM telegram_quiz WHERE id = $1 AND status = 'draft' RETURNING id`, [id]);
      return send(chatId, r.rows.length ? 'Annulé, rien n\'a été publié.' : 'Ce quiz n\'est plus en attente.');
    }

    // Le changement d'état d'abord : un double appui ne publie pas deux fois.
    const r = await pool.query(
      `UPDATE telegram_quiz SET status = 'published' WHERE id = $1 AND status = 'draft' RETURNING *`, [id]);
    if (!r.rows.length) return send(chatId, 'Ce quiz n\'est plus en attente.');
    let sent;
    try {
      sent = await sendQuiz(CHANNEL, r.rows[0], { inline_keyboard: [[
        { text: '✍️ Écrire ma réponse', url: `https://t.me/${botUsername}?start=q${id}` },
      ]] });
    } catch (err) {
      await pool.query(`UPDATE telegram_quiz SET status = 'draft' WHERE id = $1`, [id]);
      logError('publication', err);
      return send(chatId, 'La publication a échoué. Vérifie le canal avant d\'appuyer de nouveau sur Publier.');
    }
    notifyWhatsappShare(r.rows[0].post_text, sent && sent.message_id).catch(() => {});
    return send(chatId, 'Publié dans le canal ✅');
  }

  async function onStart(msg, param) {
    const chatId = msg.chat.id;
    const m = String(param || '').match(/^q(\d{1,9})$/);
    if (m) {
      const r = await pool.query(`SELECT * FROM telegram_quiz WHERE id = $1 AND status = 'published'`, [Number(m[1])]);
      if (r.rows.length) {
        await pool.query(
          `INSERT INTO telegram_quiz_pending (user_id, quiz_id) VALUES ($1, $2)
           ON CONFLICT (user_id) DO UPDATE SET quiz_id = $2`,
          [String(msg.from.id), r.rows[0].id]);
        return send(chatId, `Que signifie ce mot ?\n\n${r.rows[0].word}\n\nÉcris ta réponse 👇`);
      }
    }
    return send(chatId,
      'Salam alaikum ! Pour jouer, appuie sur « ✍️ Écrire ma réponse » sous un quiz du canal : ' +
      `https://t.me/${CHANNEL.replace('@', '')}`);
  }

  async function onAnswer(msg) {
    const userId = String(msg.from.id);
    const r = await pool.query(`SELECT quiz_id FROM telegram_quiz_pending WHERE user_id = $1`, [userId]);
    if (!r.rows.length) return onStart(msg);
    if (!msg.text) return send(msg.chat.id, 'Écris ta réponse en texte 🙂');

    const q = await pool.query(`SELECT * FROM telegram_quiz WHERE id = $1`, [r.rows[0].quiz_id]);
    await pool.query(`DELETE FROM telegram_quiz_pending WHERE user_id = $1`, [userId]);
    if (!q.rows.length) return onStart(msg);

    const quiz = q.rows[0];
    const answers = JSON.parse(quiz.answers);
    const solution = `${quiz.word} = ${answers[0]}`;
    const verdict = {
      juste: `✅ Bravo, bonne réponse !\n\n${solution}`,
      presque: `🟡 Presque ! Vérifie l'orthographe.\n\n${solution}`,
      faux: `❌ Pas cette fois.\n\nLa bonne réponse : ${solution}`,
    }[grade(msg.text, answers)];

    return send(msg.chat.id, `${verdict}\n\nApprends l'arabe avec nous : www.medinimmersion.com`);
  }

  async function handle(update) {
    await ensureTables();
    if (update.callback_query) return onButton(update.callback_query);

    const msg = update.message;
    if (!msg || !msg.from || msg.chat.type !== 'private') return;

    const text = msg.text || '';
    const start = text.match(/^\/start(?:\s+(\S+))?/);
    if (start) return onStart(msg, start[1]);
    if (msg.video || msg.photo || msg.document) {
      // Un abonné qui envoie une image n'a pas à voir les consignes de publication.
      if (await canPublish(msg.from.id)) return prepare(msg);
      return onAnswer(msg);
    }
    if (/^\/publier/i.test(text)) return prepare(msg);
    return onAnswer(msg);
  }

  router.post(WEBHOOK_PATH, (req, res) => {
    if (req.get('X-Telegram-Bot-Api-Secret-Token') !== secret) return res.sendStatus(401);
    res.sendStatus(200);
    handle(req.body || {}).catch(err => logError('message', err));
  });

  // Branchement automatique auprès de Telegram au démarrage. On passe par l'adresse
  // Render directe : Cloudflare peut refuser les appels qui ne viennent pas d'un navigateur.
  const baseUrl = process.env.TELEGRAM_WEBHOOK_BASE || process.env.RENDER_EXTERNAL_URL;
  if (baseUrl) {
    (async () => {
      const me = await api('getMe');
      botUsername = me.username;
      await api('setWebhook', {
        url: baseUrl.replace(/\/$/, '') + WEBHOOK_PATH,
        secret_token: secret,
        allowed_updates: ['message', 'callback_query'],
      });
      console.log('[telegram-quiz] bot branché ✓');
      // Diagnostic (sans secret) : le bot est-il administrateur du canal, avec le droit de publier ?
      try {
        const m = await api('getChatMember', { chat_id: CHANNEL, user_id: me.id });
        const ok = m.status === 'creator' || (m.status === 'administrator' && m.can_post_messages === true);
        console.log(`[telegram-quiz] bot @${me.username} dans ${CHANNEL} : ${m.status}, publication ${ok ? 'autorisée ✓' : 'NON autorisée ✗'}`);
      } catch (err) { logError('canal (le bot est-il administrateur du canal ?)', err); }
      // Diagnostic de la chaîne (utile avant une publicité : Telegram veut une chaîne publique, avec photo et description).
      try {
        const chat = await api('getChat', { chat_id: CHANNEL });
        const count = await api('getChatMemberCount', { chat_id: CHANNEL });
        console.log(`[telegram-quiz] chaîne ${CHANNEL} : ${chat.username ? 'publique' : 'privée'}, ${count} abonnés, ` +
          `photo ${chat.photo ? 'oui' : 'NON'}, description ${chat.description ? `oui (${String(chat.description).length} car.)` : 'NON'}`);
      } catch (err) { logError('diagnostic de la chaîne', err); }
    })().catch(err => logError('branchement', err));
  }

  // ─── PUBLICATION PROGRAMMÉE ──────────────────────────────────
  // Le site publie tout seul, à l'heure indiquée, les quiz listés dans db/telegram-queue.json :
  //   [{ "slot": "cuisine-03", "at": "2026-12-03T16:50:00Z", "word": "صَحْنٌ",
  //      "answers": ["une assiette", "assiette"], "video": "https://…/video.mp4", "text": "…" }]
  // Un créneau (slot) n'est publié qu'une fois ; il part au plus tard 20 h après l'heure prévue.
  const QUEUE_FILE = path.join(__dirname, '..', 'db', 'telegram-queue.json');
  const MAX_LATE_MS = 20 * 3600 * 1000;
  const MAX_TRIES = 5;
  const queueFailures = new Map();

  function loadQueue() {
    try {
      const list = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
      return Array.isArray(list) ? list : [];
    } catch (err) {
      if (err.code !== 'ENOENT') logError('file de programmation illisible', err);
      return [];
    }
  }

  async function publishQueued(item) {
    await ensureTables();
    // Verrou : un seul envoi par créneau, même si le site redémarre ou tourne en double.
    const claim = await pool.query(
      `INSERT INTO telegram_quiz_queue (slot) VALUES ($1) ON CONFLICT DO NOTHING RETURNING slot`, [item.slot]);
    if (!claim.rows.length) return;
    try {
      botUsername = (await api('getMe')).username;
      const text = item.text || DEFAULT_TEXT;
      const ins = await pool.query(
        `INSERT INTO telegram_quiz (word, answers, post_text, media_type, file_id, status)
         VALUES ($1, $2, $3, 'video', $4, 'published') RETURNING id`,
        [item.word, JSON.stringify(item.answers), text, item.video]);
      const id = ins.rows[0].id;
      let sent;
      try {
        sent = await api('sendVideo', {
          chat_id: CHANNEL, video: item.video, caption: text,
          reply_markup: { inline_keyboard: [[
            { text: '✍️ Écrire ma réponse', url: `https://t.me/${botUsername}?start=q${id}` },
          ]] },
        });
      } catch (err) {
        await pool.query('DELETE FROM telegram_quiz WHERE id = $1', [id]);
        throw err;
      }
      await pool.query('UPDATE telegram_quiz_queue SET quiz_id = $2 WHERE slot = $1', [item.slot, id]);
      console.log(`[telegram-quiz] « ${item.slot} » publié dans ${CHANNEL} ✓`);
      await notifyWhatsappShare(text, sent && sent.message_id);
    } catch (err) {
      await pool.query('DELETE FROM telegram_quiz_queue WHERE slot = $1', [item.slot]).catch(() => {});
      throw err;
    }
  }

  let queueRunning = false;
  async function queueTick() {
    if (queueRunning) return;
    queueRunning = true;
    try {
      const now = Date.now();
      for (const item of loadQueue()) {
        const at = Date.parse(item && item.at);
        if (!item || !item.slot || !item.word || !item.video || !Array.isArray(item.answers) || !item.answers.length || !at) continue;
        if (at > now || now - at > MAX_LATE_MS) continue;
        if ((queueFailures.get(item.slot) || 0) >= MAX_TRIES) continue;
        try {
          await publishQueued(item);
        } catch (err) {
          queueFailures.set(item.slot, (queueFailures.get(item.slot) || 0) + 1);
          logError(`publication programmée « ${item.slot} » (essai ${queueFailures.get(item.slot)}/${MAX_TRIES})`, err);
        }
      }
    } catch (err) {
      logError('publication programmée', err);
    } finally {
      queueRunning = false;
    }
  }
  setTimeout(queueTick, 10 * 1000);
  setInterval(queueTick, 60 * 1000);

  return router;
};

module.exports.grade = grade;
module.exports.parsePublish = parsePublish;
module.exports.buildShareText = buildShareText;
