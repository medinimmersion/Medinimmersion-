/**
 * routes/kalam-signup.js — Inscription publique « Kalam AI » (utiliser uniquement l'IA).
 * L'utilisateur choisit un forfait, crée son compte, paie via PayPal ;
 * le gérant valide le paiement dans Paiements → Kalam (active le temps).
 */
'use strict';

const PAYPAL_LINK = 'https://paypal.me/medinimmersion';

// Forfaits officiels (synchronisés au démarrage).
// Forfaits MENSUELS : minutes_per_day contient ici les minutes valables sur toute la période (period = 'month').
// Les minutes non utilisées au bout de 30 jours sont perdues.
const DEFAULT_PACKAGES = [
  { name: 'Découverte',    minutes_per_day: 120, period: 'month', price_euros: 5.90,  duration_days: 30 },
  { name: 'Apprentissage', minutes_per_day: 240, period: 'month', price_euros: 11.90, duration_days: 30 },
  { name: 'Progression',   minutes_per_day: 480, period: 'month', price_euros: 19.90, duration_days: 30 },
  { name: 'Immersion',     minutes_per_day: 720, period: 'month', price_euros: 27.90, duration_days: 30 },
];

// Texte du quota d'un forfait : « 120 min/mois » (mensuel) ou « 10 min/jour » (ancien forfait quotidien)
function quotaLabel(minutes, period) {
  if (minutes === -1) return 'illimité';
  return minutes + (period === 'month' ? ' min/mois' : ' min/jour');
}

const OBJECTIFS = ['alphabet', 'lecture', 'ecriture', 'conversation'];

// Prix des livres du programme (Niveau 1 à 11)
const BOOK_PRICES = { 1: 10, 2: 12, 3: 14, 4: 14, 5: 14, 6: 13, 7: 13, 8: 13, 9: 13, 10: 13, 11: 17 };
function bookLabel(n) { return n === 11 ? 'Niveau 11 — Expression (سيرة طالب علم)' : `Niveau ${n}`; }
// Ces objectifs nécessitent l'achat du livre correspondant
const OBJECTIFS_AVEC_LIVRE = ['alphabet', 'lecture', 'ecriture'];

// Essai gratuit offert à chaque nouvel inscrit : 1 min 30, UNE SEULE FOIS (jamais remis à zéro).
// À la fin de l'essai, la page Kalam propose le forfait (voir POST /api/kalam/subscribe).
const KALAM_TRIAL_SECONDS = 90;

module.exports = function (pool, opts) {
  const router = require('express').Router();
  const crypto = require('crypto');

  // Prépare la colonne objectif + synchronise les forfaits officiels (idempotent).
  // Les tarifs officiels de l'école priment : les anciens forfaits hors liste sont désactivés.
  const initDone = (async () => {
    try {
      await pool.query("ALTER TABLE students ADD COLUMN IF NOT EXISTS kalam_objectif VARCHAR");
      await pool.query("ALTER TABLE students ADD COLUMN IF NOT EXISTS kalam_trial BOOLEAN DEFAULT false");
      await pool.query("ALTER TABLE students ADD COLUMN IF NOT EXISTS kalam_period TEXT DEFAULT 'day'");
      await pool.query("ALTER TABLE students ADD COLUMN IF NOT EXISTS kalam_period_start DATE");
      await pool.query("ALTER TABLE kalam_packages ADD COLUMN IF NOT EXISTS period TEXT DEFAULT 'day'");
      await pool.query("ALTER TABLE kalam_payments ADD COLUMN IF NOT EXISTS period TEXT DEFAULT 'day'");
      for (const p of DEFAULT_PACKAGES) {
        const ex = await pool.query('SELECT id FROM kalam_packages WHERE name = $1 LIMIT 1', [p.name]);
        if (ex.rows.length) {
          await pool.query(
            `UPDATE kalam_packages SET minutes_per_day = $2, price_euros = $3, duration_days = $4, period = $5, active = true WHERE id = $1`,
            [ex.rows[0].id, p.minutes_per_day, p.price_euros, p.duration_days, p.period]);
        } else {
          await pool.query(
            `INSERT INTO kalam_packages (name, minutes_per_day, price_euros, duration_days, period)
             VALUES ($1, $2, $3, $4, $5)`,
            [p.name, p.minutes_per_day, p.price_euros, p.duration_days, p.period]);
        }
      }
      const off = await pool.query(
        `UPDATE kalam_packages SET active = false WHERE active = true AND name <> ALL($1) RETURNING name`,
        [DEFAULT_PACKAGES.map(p => p.name)]);
      console.log('[kalam-signup] forfaits synchronisés' + (off.rowCount ? ' (désactivés: ' + off.rows.map(r => r.name).join(', ') + ')' : ''));
    } catch (e) { console.error('[kalam-signup] init:', e.message); }
  })();

  // GET /api/kalam/books — liste des livres du programme avec leurs prix (public)
  router.get('/api/kalam/books', (req, res) => {
    res.json(Object.keys(BOOK_PRICES).map(n => ({
      niveau: parseInt(n, 10), label: bookLabel(parseInt(n, 10)), price_euros: BOOK_PRICES[n],
    })));
  });

  // POST /api/kalam/signup — crée le compte + la demande de forfait (paiement en attente)
  router.post('/api/kalam/signup', async (req, res) => {
    try {
      await initDone;
      const { prenom, nom, email, whatsapp, gender, password, package_id, objectif, book_niveau } = req.body || {};
      if (!prenom || !nom) return res.status(400).json({ error: 'Prénom et nom requis.' });
      if (!email && !whatsapp) return res.status(400).json({ error: 'Email ou WhatsApp requis (pour te connecter).' });
      if (!password || String(password).length < 4) return res.status(400).json({ error: 'Mot de passe requis (4 caractères minimum).' });
      const pkgId = parseInt(package_id, 10);
      if (!pkgId) return res.status(400).json({ error: 'Choisis un forfait.' });
      const obj = OBJECTIFS.includes(objectif) ? objectif : 'conversation';

      // Livre : obligatoire pour alphabet / lecture / écriture
      let book = null;
      const bn = parseInt(book_niveau, 10);
      if (OBJECTIFS_AVEC_LIVRE.includes(obj)) {
        if (!bn || !BOOK_PRICES[bn]) return res.status(400).json({ error: 'Choisis ton livre (Niveau 1 à 11) — il est requis pour cet objectif.' });
        book = { niveau: bn, label: bookLabel(bn), price_euros: BOOK_PRICES[bn] };
      } else if (bn && BOOK_PRICES[bn]) {
        book = { niveau: bn, label: bookLabel(bn), price_euros: BOOK_PRICES[bn] }; // livre optionnel
      }

      const pk = await pool.query('SELECT * FROM kalam_packages WHERE id = $1 AND active = true', [pkgId]);
      if (!pk.rows.length) return res.status(404).json({ error: 'Forfait introuvable.' });
      const p = pk.rows[0];

      // Unicité
      if (email) {
        const e = await pool.query('SELECT id FROM students WHERE LOWER(email) = LOWER($1)', [email.trim()]);
        if (e.rows.length) return res.status(409).json({ error: 'Cet email est déjà utilisé. Connecte-toi sur /kalam.' });
      }
      if (whatsapp) {
        const w = await pool.query(
          'SELECT id FROM students WHERE REPLACE(REPLACE(whatsapp, $1, $2), $3, $4) = REPLACE(REPLACE($5, $1, $2), $3, $4)',
          ['+', '', ' ', '', whatsapp]);
        if (w.rows.length) return res.status(409).json({ error: 'Ce numéro WhatsApp est déjà utilisé. Connecte-toi sur /kalam.' });
      }

      // Compte validé et actif : l'élève peut se connecter tout de suite
      // (essai gratuit ; le forfait s'active à la validation du paiement)
      const objectifStocke = obj + (book ? ` · livre ${book.label}` : '');
      const st = await pool.query(
        `INSERT INTO students (nom, prenom, whatsapp, email, gender, password_hash, validation_status, status, kalam_objectif, kalam_seconds_total, kalam_seconds_used, kalam_trial)
         VALUES ($1, $2, $3, $4, $5, $6, 'validated', 'active', $7, $8, 0, true)
         RETURNING id, nom, prenom, email, whatsapp`,
        [nom.trim(), prenom.trim(), (whatsapp || '').trim(),
         email ? email.trim().toLowerCase() : null, gender || null,
         opts.hashPassword(password), objectifStocke, KALAM_TRIAL_SECONDS]);
      const student = st.rows[0];

      // Total = forfait + livre éventuel (le gérant voit le montant complet à valider)
      const total = Number(p.price_euros) + (book ? book.price_euros : 0);

      // Demande de forfait (paiement en attente — le gérant valide dans Paiements → Kalam)
      await pool.query(
        `INSERT INTO kalam_payments (student_id, package_id, minutes_per_day, period, price_euros, payment_status)
         VALUES ($1, $2, $3, $4, $5, 'unpaid')`,
        [student.id, p.id, p.minutes_per_day, p.period || 'day', total]);

      // Notification au gérant (sans bloquer la réponse)
      const objLabels = { alphabet: 'Apprendre l\'alphabet', lecture: 'Apprendre à lire', ecriture: 'Apprendre à écrire', conversation: 'Conversation' };
      if (opts.sendEmail) {
        opts.sendEmail(
          opts.OWNER_EMAIL || 'contact.medinimmersion@gmail.com',
          'Nouvelle inscription Kalam AI',
          `<h2>Nouvelle inscription Kalam AI</h2>
           <p><b>${prenom} ${nom}</b> — ${email || ''} ${whatsapp || ''}</p>
           <p>Forfait : <b>${p.name}</b> (${quotaLabel(p.minutes_per_day, p.period)}) — ${p.price_euros}€/mois</p>
           <p>Objectif : ${objLabels[obj]}</p>
           ${book ? `<p>Livre : <b>${book.label}</b> — ${book.price_euros}€ (à remettre à l'élève après paiement, ex. via Livres → « Donner à un élève »)</p>` : ''}
           <p>TOTAL À RECEVOIR : <b>${total.toFixed(2)}€</b></p>
           <p>Valide le paiement dans Espace Gérant → Paiements → Kalam une fois le PayPal reçu.</p>`
        ).catch(() => {});
      }

      res.json({
        success: true,
        student: { id: student.id, prenom: student.prenom },
        package: { name: p.name, price_euros: Number(p.price_euros).toFixed(2), minutes_per_day: p.minutes_per_day, period: p.period || 'day' },
        book: book,
        total: total.toFixed(2),
        objectif: obj,
        paypal: `${PAYPAL_LINK}/${total.toFixed(2)}EUR`,
        message: 'Compte créé ! Règle ton forfait via PayPal ; il sera activé dès réception. En attendant, tu as 1 min 30 offerte (une seule fois) pour essayer Kalam.',
      });
    } catch (err) {
      console.error('[kalam/signup]', err.message);
      res.status(500).json({ error: 'Erreur serveur' });
    }
  });

  // POST /api/kalam/subscribe — un élève DÉJÀ inscrit choisit un forfait (proposé quand son essai gratuit est fini).
  // Crée une demande de paiement « en attente » ; le gérant la valide dans Paiements → Kalam, ce qui active le temps.
  router.post('/api/kalam/subscribe', opts.requireStudentAuth, async (req, res) => {
    try {
      await initDone;
      const pkgId = parseInt((req.body || {}).package_id, 10);
      if (!pkgId) return res.status(400).json({ error: 'Choisis un forfait.' });
      const pk = await pool.query('SELECT * FROM kalam_packages WHERE id = $1 AND active = true', [pkgId]);
      if (!pk.rows.length) return res.status(404).json({ error: 'Forfait introuvable.' });
      const p = pk.rows[0];
      const st = await pool.query('SELECT id, nom, prenom, email, whatsapp FROM students WHERE id = $1', [req.studentId]);
      if (!st.rows.length) return res.status(404).json({ error: 'Élève introuvable.' });
      const student = st.rows[0];
      const total = Number(p.price_euros);

      // Une demande en attente pour le même forfait est réutilisée (pas de doublon dans Paiements → Kalam)
      const ex = await pool.query(
        "SELECT id FROM kalam_payments WHERE student_id = $1 AND package_id = $2 AND payment_status = 'unpaid' LIMIT 1",
        [student.id, p.id]);
      if (!ex.rows.length) {
        await pool.query(
          `INSERT INTO kalam_payments (student_id, package_id, minutes_per_day, period, price_euros, payment_status)
           VALUES ($1, $2, $3, $4, $5, 'unpaid')`,
          [student.id, p.id, p.minutes_per_day, p.period || 'day', total]);
        if (opts.sendEmail) {
          const h = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
          opts.sendEmail(
            opts.OWNER_EMAIL || 'contact.medinimmersion@gmail.com',
            'Kalam AI : un élève choisit un forfait',
            `<h2>Demande de forfait Kalam AI</h2>
             <p><b>${h(student.prenom)} ${h(student.nom)}</b> — ${h(student.email)} ${h(student.whatsapp)}</p>
             <p>Forfait : <b>${h(p.name)}</b> (${quotaLabel(p.minutes_per_day, p.period)}) — ${total.toFixed(2)}€/mois</p>
             <p>Valide le paiement dans Espace Gérant → Paiements → Kalam une fois le PayPal reçu.</p>`
          ).catch(() => {});
        }
      }
      res.json({
        success: true,
        package: { name: p.name, price_euros: total.toFixed(2), minutes_per_day: p.minutes_per_day, period: p.period || 'day' },
        total: total.toFixed(2),
        paypal: `${PAYPAL_LINK}/${total.toFixed(2)}EUR`,
      });
    } catch (err) {
      console.error('[kalam/subscribe]', err.message);
      res.status(500).json({ error: 'Erreur serveur' });
    }
  });

  return router;
};
