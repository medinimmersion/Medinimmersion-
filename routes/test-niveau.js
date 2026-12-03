/**
 * routes/test-niveau.js — Test de niveau gratuit (page /test-niveau)
 *
 * Le test lui-même tourne dans la page (test-niveau.html). Ce fichier ne sert qu'à garder
 * le contact de la personne qui veut recevoir son résultat par email :
 *   POST /api/test-niveau            enregistre le contact, envoie l'email de résultat, prévient le gérant
 *   GET  /api/test-niveau/desinscription?t=…   désinscription en un clic (lien présent dans chaque email)
 *   GET  /api/admin/test-niveau/leads          liste des contacts (gérant)
 */
'use strict';

const crypto = require('crypto');

const APP_URL = () => process.env.APP_URL || 'https://medinimmersion.com';

// Contenu des résultats (d'après les livres des 11 niveaux de la boutique)
const LEVELS = {
  1: {
    nom: 'Niveau 1',
    titre: 'Tu commences par la lecture',
    texte: 'Tu vas apprendre à lire l\'arabe avec une prononciation soignée : les lettres, leurs points d\'articulation, puis une lecture fluide et une écriture correcte.',
  },
  2: {
    nom: 'Niveau 2',
    titre: 'Tu sais lire : place au vocabulaire',
    texte: 'Tu vas construire ton vocabulaire de base : la famille, les chiffres, les couleurs, les jours, le corps, les vêtements, la maison, l\'école, la mosquée…',
  },
  3: {
    nom: 'Niveau 3',
    titre: 'Tu es prêt(e) pour la grammaire',
    texte: 'Tu vas apprendre à construire des phrases : les types de mots, les pronoms démonstratifs et les différents temps, avec des textes et des exercices après chaque leçon.',
  },
  4: {
    nom: 'Niveau 4',
    titre: 'Tu enrichis ton vocabulaire en contexte',
    texte: 'Tu vas élargir ton vocabulaire (cuisine, restaurant, transports, médecine…) à travers des textes sur la langue arabe, le Prophète صلى الله عليه وسلم et le noble Coran.',
  },
  5: {
    nom: 'Niveau 5',
    titre: 'Tu abordes des textes plus riches',
    texte: 'Tu vas découvrir de nouveaux textes : la connaissance de ton Seigneur, la biographie d\'Abû Bakr رضي الله عنه, l\'hôpital et la pharmacie, avec une introduction à la rhétorique et à la poésie.',
  },
  6: {
    nom: 'Niveau 6',
    titre: 'Tu entres dans la grammaire et la morphologie',
    texte: 'Tu vas enrichir ton vocabulaire (premiers secours, cérémonie de mariage, hôtel) avec des textes sur l\'imam al-Bukhary et le comportement de l\'étudiant en science, et de nombreuses règles de grammaire, de morphologie et de poésie.',
  },
  7: {
    nom: 'Niveau 7',
    titre: 'Tu consolides ta grammaire et ton vocabulaire',
    texte: 'Tu vas travailler le vocabulaire des équipements de la maison et de la demande de visa, avec des textes sur la biographie d\'Omar رضي الله عنه, le jour de l\'Aïd et le sens du Tawhid, et de nouvelles règles de grammaire et de poésie.',
  },
  8: {
    nom: 'Niveau 8',
    titre: 'Tu vas vers des textes plus profonds',
    texte: 'Tu vas lire des textes sur le sentier vers Allah, la biographie de Cheikh Ibn Taymiyyah رحمه الله et le rôle de la femme dans la communauté, avec la météo et le sport comme champs lexicaux.',
  },
  9: {
    nom: 'Niveau 9',
    titre: 'Tu approches de la fin du parcours',
    texte: 'Tu vas étudier la biographie d\'Othman et d\'Ali رضي الله عنهما et celle des compagnons, la vie d\'ici-bas et l\'éducation des enfants, avec de nombreuses règles de grammaire et de morphologie.',
  },
  10: {
    nom: 'Niveau 10 ou plus',
    titre: 'Tu as un très bon niveau',
    texte: 'Tu peux viser les derniers niveaux : le niveau 10 (naissance, poème sur l\'Andalousie, grammaire et morphologie) et le niveau 11, qui reprend tous les textes pour perfectionner ton expression.',
  },
};

const BANDES = ['debutant', 'intermediaire', 'avance'];
const BANDE_NOM = { debutant: 'débutant', intermediaire: 'intermédiaire', avance: 'avancé' };
const NOTE_NIVEAU = 'Ce résultat est une première estimation : ton niveau sera confirmé avec un professeur.';

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
}

function buildEmail({ prenom, niveau, score, unsubUrl }) {
  const lv = LEVELS[niveau];
  const site = APP_URL();
  const subject = `Ton niveau en arabe : ${lv.nom} — Médin'Immersion`;
  const html = `<!DOCTYPE html><html lang="fr"><body style="margin:0;background:#FDFAF3;font-family:Arial,Helvetica,sans-serif;color:#1A1A1A;">
<div style="max-width:560px;margin:0 auto;padding:24px 16px;">
  <div style="background:#0F3D26;color:#fff;border-radius:16px 16px 0 0;padding:22px 24px;text-align:center;">
    <div style="font-size:20px;font-weight:700;">Médin'Immersion</div>
    <div style="font-size:13px;color:#D4A843;margin-top:4px;">L'apprentissage en action</div>
  </div>
  <div style="background:#fff;border-radius:0 0 16px 16px;padding:28px 24px;border:1px solid #EDE4C8;border-top:none;">
    <p style="font-size:16px;margin:0 0 14px;">Salam ${escapeHtml(prenom)},</p>
    <p style="font-size:15px;line-height:1.6;margin:0 0 18px;">Merci d'avoir passé le test de niveau. Voici ton résultat (${score}/10 bonnes réponses) :</p>
    <div style="background:#FDFAF3;border:1px solid #EDE4C8;border-radius:14px;padding:18px 20px;margin:0 0 18px;text-align:center;">
      <div style="font-size:26px;font-weight:700;color:#1B5E3A;">${escapeHtml(lv.nom)}</div>
      <div style="font-size:15px;color:#B8953A;font-weight:700;margin-top:4px;">${escapeHtml(lv.titre)}</div>
    </div>
    <p style="font-size:15px;line-height:1.6;margin:0 0 18px;">${escapeHtml(lv.texte)}</p>
    <p style="font-size:13px;line-height:1.6;color:#5A5247;margin:0 0 22px;">${escapeHtml(NOTE_NIVEAU)}</p>
    <div style="text-align:center;margin:0 0 22px;">
      <a href="${site}/inscription" style="display:inline-block;background:#B8953A;color:#0F3D26;text-decoration:none;font-weight:700;padding:14px 28px;border-radius:50px;font-size:15px;">Commencer mes cours</a>
    </div>
    <p style="font-size:13px;line-height:1.6;color:#5A5247;margin:0;">Tu peux aussi voir <a href="${site}/nos-cours" style="color:#1B5E3A;">nos cours</a> et <a href="${site}/tarifs" style="color:#1B5E3A;">les tarifs</a>. Une question ? Écris-nous à contact.medinimmersion@gmail.com.</p>
  </div>
  <p style="font-size:11px;color:#8a8170;text-align:center;line-height:1.6;margin:16px 0 0;">Tu reçois cet email parce que tu as passé le test de niveau sur ${escapeHtml(site.replace(/^https?:\/\//, ''))} et accepté de recevoir nos messages.<br><a href="${unsubUrl}" style="color:#8a8170;">Me désinscrire</a></p>
</div></body></html>`;
  const text = `Salam ${prenom},\n\nVoici ton résultat au test de niveau (${score}/10) : ${lv.nom} — ${lv.titre}.\n\n${lv.texte}\n\n${NOTE_NIVEAU}\n\nCommencer : ${site}/inscription\nNos cours : ${site}/nos-cours\n\nMédin'Immersion — L'apprentissage en action\nMe désinscrire : ${unsubUrl}\n`;
  return { subject, html, text };
}

module.exports = function (pool, opts) {
  const router = require('express').Router();
  const sendEmail = opts && opts.sendEmail;

  let tablePromise = null;
  function ensureTable() {
    if (!tablePromise) {
      tablePromise = (async () => {
        await pool.query(`CREATE TABLE IF NOT EXISTS level_test_leads (
          id SERIAL PRIMARY KEY,
          prenom TEXT NOT NULL,
          email TEXT NOT NULL,
          niveau INTEGER NOT NULL,
          score INTEGER NOT NULL,
          consent BOOLEAN NOT NULL DEFAULT FALSE,
          unsub_token TEXT NOT NULL,
          unsubscribed BOOLEAN NOT NULL DEFAULT FALSE,
          email_sent BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
        await pool.query('CREATE INDEX IF NOT EXISTS level_test_leads_email_idx ON level_test_leads (LOWER(email))');
        await pool.query('ALTER TABLE level_test_leads ADD COLUMN IF NOT EXISTS bande TEXT');
        await pool.query('ALTER TABLE level_test_leads ADD COLUMN IF NOT EXISTS source TEXT');
      })().catch(err => { tablePromise = null; throw err; });
    }
    return tablePromise;
  }

  // Limite simple en mémoire : 10 envois par heure et par visiteur (évite qu'on s'en serve pour inonder des boîtes mail).
  const hits = new Map();
  function tooMany(req) {
    const ip = String(req.headers['cf-connecting-ip'] || req.ip || 'x');
    const now = Date.now();
    const list = (hits.get(ip) || []).filter(t => now - t < 3600e3);
    list.push(now);
    hits.set(ip, list);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < 3600e3)) hits.delete(k);
    return list.length > 10;
  }

  // Notification push sur le téléphone du gérant (sans email ni nom de famille : ça passe par un serveur tiers).
  async function notifyPhone(title, message) {
    const topic = process.env.NTFY_TOPIC;
    if (!topic) return;
    const fetchFn = typeof fetch === 'function' ? fetch : require('node-fetch');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const r = await fetchFn('https://ntfy.sh/' + encodeURIComponent(topic), {
        method: 'POST',
        headers: { Title: title, Priority: 'default', Tags: 'mortar_board', Click: APP_URL() + '/admin-gerant.html' },
        body: message,
        signal: ctrl.signal,
      });
      if (!r.ok) console.error('[test-niveau] ntfy HTTP', r.status);
    } catch (err) {
      const hidden = String(err && err.message).split(topic).join('***').split(encodeURIComponent(topic)).join('***');
      console.error('[test-niveau] ntfy échec :', hidden);
    } finally {
      clearTimeout(timer);
    }
  }

  router.post('/api/test-niveau', async (req, res) => {
    try {
      const b = req.body || {};
      if (b.website) return res.json({ ok: true }); // champ piège : seuls les robots le remplissent
      if (tooMany(req)) return res.status(429).json({ error: 'Trop de demandes. Réessaie un peu plus tard.' });

      const prenom = String(b.prenom || '').replace(/[<>]/g, '').trim().slice(0, 60);
      const email = String(b.email || '').trim().toLowerCase();
      const niveau = Number(b.niveau);
      const score = Number(b.score);
      if (!prenom) return res.status(400).json({ error: 'Indique ton prénom ou ta kounia.' });
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return res.status(400).json({ error: 'Cette adresse email ne semble pas valide.' });
      if (b.consent !== true) return res.status(400).json({ error: 'Coche la case pour recevoir ton résultat.' });
      if (!Number.isInteger(niveau) || niveau < 1 || niveau > 10 || !Number.isInteger(score) || score < 0 || score > 10) {
        return res.status(400).json({ error: 'Résultat invalide.' });
      }
      const bande = BANDES.includes(b.bande) ? b.bande : null;
      const source = String(b.source || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20) || null;

      await ensureTable();
      const recent = await pool.query(
        `SELECT 1 FROM level_test_leads WHERE LOWER(email) = $1 AND email_sent = TRUE AND created_at > NOW() - INTERVAL '24 hours' LIMIT 1`, [email]);
      if (recent.rows.length) return res.json({ ok: true, already: true });

      const token = crypto.randomBytes(24).toString('hex');
      const ins = await pool.query(
        `INSERT INTO level_test_leads (prenom, email, niveau, score, consent, unsub_token, bande, source)
         VALUES ($1, $2, $3, $4, TRUE, $5, $6, $7) RETURNING id`,
        [prenom, email, niveau, score, token, bande, source]);
      const id = ins.rows[0].id;

      let emailSent = false;
      if (typeof sendEmail === 'function') {
        const unsubUrl = `${APP_URL()}/api/test-niveau/desinscription?t=${token}`;
        const mail = buildEmail({ prenom, niveau, score, unsubUrl });
        emailSent = !!(await sendEmail(email, mail.subject, mail.html, mail.text));
        if (emailSent) await pool.query('UPDATE level_test_leads SET email_sent = TRUE WHERE id = $1', [id]);
      }

      notifyPhone('Nouveau test de niveau', `${prenom} : ${LEVELS[niveau].nom} (${score}/10)${bande ? ', parcours ' + BANDE_NOM[bande] : ''}${source ? ', source ' + source : ''}`).catch(() => {});
      res.json({ ok: true, emailSent });
    } catch (err) {
      console.error('[test-niveau]', err.message);
      res.status(500).json({ error: 'Une erreur est survenue. Réessaie dans un instant.' });
    }
  });

  router.get('/api/test-niveau/desinscription', async (req, res) => {
    let message = 'Ce lien n\'est pas valide.';
    const t = String(req.query.t || '');
    if (/^[a-f0-9]{48}$/.test(t)) {
      try {
        await ensureTable();
        const r = await pool.query('UPDATE level_test_leads SET unsubscribed = TRUE WHERE unsub_token = $1 RETURNING id', [t]);
        if (r.rows.length) message = 'Tu es bien désinscrit(e). Tu ne recevras plus d\'emails de notre part à ce sujet.';
      } catch (err) {
        console.error('[test-niveau/desinscription]', err.message);
        message = 'Une erreur est survenue. Réessaie dans un instant.';
      }
    }
    res.set('Cache-Control', 'no-store');
    res.type('html').send(`<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Désinscription — Médin'Immersion</title></head><body style="margin:0;background:#0F3D26;font-family:Arial,Helvetica,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px;"><div style="background:#fff;border-radius:20px;padding:32px 24px;max-width:420px;text-align:center;"><div style="font-size:20px;font-weight:700;color:#0F3D26;margin-bottom:12px;">Médin'Immersion</div><p style="font-size:15px;line-height:1.6;color:#1A1A1A;margin:0 0 20px;">${escapeHtml(message)}</p><a href="/" style="color:#1B5E3A;font-weight:700;">Retour au site</a></div></body></html>`);
  });

  router.get('/api/admin/test-niveau/leads', opts.requireAdmin, async (req, res) => {
    try {
      await ensureTable();
      const r = await pool.query(
        'SELECT id, prenom, email, niveau, score, bande, source, consent, unsubscribed, email_sent, created_at FROM level_test_leads ORDER BY created_at DESC LIMIT 500');
      res.json(r.rows);
    } catch (err) {
      console.error('[test-niveau/leads]', err.message);
      res.status(500).json({ error: 'Erreur serveur' });
    }
  });

  return router;
};

module.exports.buildEmail = buildEmail;
module.exports.LEVELS = LEVELS;
