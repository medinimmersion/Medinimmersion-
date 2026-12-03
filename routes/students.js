/**
 * routes/students.js — Student registration and account management
 * Owns: /api/students register + per-student account endpoints
 * Does NOT own: bookings (see bookings.js)
 */
'use strict';
const crypto = require('crypto');

module.exports = function (pool, opts) {
  const { hashPassword, generateToken,  sendEmail, sendWhatsApp, requireAdmin, requireStudentAuth, pool: db } = opts;
  const router = require('express').Router();

  const OWNER_EMAIL = opts.OWNER_EMAIL || 'contact.medinimmersion@gmail.com';
  const PAYPAL_LINK = 'https://paypal.me/medinimmersion';
  const PRICING = opts.PRICING;
  const ENROLLMENT_FEE = opts.ENROLLMENT_FEE;

  const courseLabels = { coran: 'Immersion Coran', arabe: 'Immersion Arabe', double_immersion: 'Double Immersion (Arabe + Coran)' };
  const formatLabels = { individual: 'Individuel', binome: 'En binôme', groupe: 'Groupe' };

  // Confirmation d'inscription par WhatsApp (via Brevo). Inactif tant que ces variables Render manquent :
  //   BREVO_API_KEY (déjà là), BREVO_WA_SENDER (numéro WhatsApp Business, ex. 33612345678),
  //   BREVO_WA_TEMPLATE_ID_INSCRIPTION (modèle approuvé par Meta, sans variable).
  // Le mot de passe temporaire n'est JAMAIS envoyé par WhatsApp (il reste dans l'email).
  // Seuls les numéros en format international (+... ou 00...) reçoivent le message.
  async function whatsappConfirm(rawNumber) {
    const key = process.env.BREVO_API_KEY;
    const sender = process.env.BREVO_WA_SENDER;
    const templateId = parseInt(process.env.BREVO_WA_TEMPLATE_ID_INSCRIPTION, 10);
    if (!key || !sender || !templateId) return;
    const t = String(rawNumber || '').trim();
    if (!/^(\+|00)/.test(t)) { console.log('[students] WhatsApp ignoré (numéro non international)'); return; }
    const num = t.replace(/\D/g, '').replace(/^00/, '');
    if (num.length < 8 || num.length > 15) return;
    try {
      const resp = await fetch('https://api.brevo.com/v3/whatsapp/sendMessage', {
        method: 'POST',
        headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ contactNumbers: [num], senderNumber: String(sender).replace(/\D/g, ''), templateId })
      });
      if (!resp.ok) {
        const detail = await resp.text().catch(() => '');
        console.error('[students] WhatsApp Brevo HTTP', resp.status, detail.slice(0, 300));
      }
    } catch (err) { console.error('[students] WhatsApp échec:', err.message); }
  }

  // Notification push sur le téléphone du gérant (appli ntfy). Ne bloque jamais l'inscription.
  // Variable d'environnement Render : NTFY_TOPIC (nom secret du canal). Sans elle, rien n'est envoyé.
  async function notifyPhone(title, message) {
    const topic = process.env.NTFY_TOPIC;
    if (!topic) { console.log('[ntfy] NTFY_TOPIC absent, notification ignorée'); return; }
    const fetchFn = typeof fetch === 'function' ? fetch : require('node-fetch');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const r = await fetchFn('https://ntfy.sh/' + encodeURIComponent(topic), {
        method: 'POST',
        headers: {
          Title: title,
          Priority: 'high',
          Tags: 'bell',
          Click: (process.env.APP_URL || 'https://medinimmersion.com') + '/admin-gerant.html',
        },
        body: message,
        signal: ctrl.signal,
      });
      if (!r.ok) console.error('[ntfy] Erreur HTTP', r.status);
      else console.log('[ntfy] Notification envoyée');
    } catch (err) {
      console.error('[ntfy] Échec:', err.message);
    } finally {
      clearTimeout(timer);
    }
  }

  // ── Offre « 20 minutes de Coran gratuites » (Coran et Double Immersion) ──────────────────────────
  // L'élève coche la case à l'inscription et propose un jour + une heure. Rien à payer. Le gérant est prévenu
  // (ntfy + email + onglet « Cours gratuits » de l'espace gérant), confirme ou propose un autre horaire.
  // Tout ce bloc est « au mieux » : une erreur ici ne bloque JAMAIS l'inscription.
  const TRIAL_COURSES = ['coran', 'double_immersion'];
  const TRIAL_MINUTES = 20;
  const OWNER_TZ = 'Africa/Algiers';
  let trialTableReady = false;

  async function ensureTrialTable() {
    if (trialTableReady) return;
    await pool.query(`CREATE TABLE IF NOT EXISTS free_trials (
      id SERIAL PRIMARY KEY,
      student_id INTEGER UNIQUE,
      course_type TEXT,
      slot_date TEXT,
      slot_time TEXT,
      tz TEXT,
      starts_at TIMESTAMPTZ,
      source TEXT,
      status TEXT DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    trialTableReady = true;
  }

  function validTz(tz) {
    if (typeof tz !== 'string' || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(tz)) return false;
    try { new Intl.DateTimeFormat('fr-FR', { timeZone: tz }); return true; } catch (e) { return false; }
  }
  function tzOffsetMs(utcMs, tz) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(utcMs)).reduce((a, p) => { a[p.type] = p.value; return a; }, {});
    const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    return asUtc - Math.floor(utcMs / 1000) * 1000;
  }
  // Jour + heure « murales » dans un fuseau → instant UTC (ms).
  function localToUtcMs(dateStr, timeStr, tz) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const [hh, mm] = timeStr.split(':').map(Number);
    const guess = Date.UTC(y, m - 1, d, hh, mm);
    const first = guess - tzOffsetMs(guess, tz);
    return guess - tzOffsetMs(first, tz);
  }
  function fmtSlot(utcMs, tz) {
    return new Intl.DateTimeFormat('fr-FR', {
      timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
    }).format(new Date(utcMs));
  }

  // Contrôle des champs jour / heure / fuseau / source. Renvoie null si invalide, sinon les valeurs nettoyées.
  function parseTrial(body) {
    if (!body) return null;
    const date = String(body.trial_date || '');
    const time = String(body.trial_time || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
    const tz = validTz(body.trial_tz) ? body.trial_tz : 'Europe/Paris';
    const utc = localToUtcMs(date, time, tz);
    const now = Date.now();
    if (!Number.isFinite(utc) || utc < now + 2 * 3600e3 || utc > now + 45 * 24 * 3600e3) return null;
    const source = String(body.trial_source || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20) || null;
    return { date, time, tz, utc, source };
  }

  async function insertTrial(studentId, courseType, t) {
    await ensureTrialTable();
    const r = await pool.query(
      `INSERT INTO free_trials (student_id, course_type, slot_date, slot_time, tz, starts_at, source)
       VALUES ($1, $2, $3, $4, $5, to_timestamp($6), $7)
       ON CONFLICT (student_id) DO NOTHING RETURNING id`,
      [studentId, courseType, t.date, t.time, t.tz, t.utc / 1000, t.source]);
    if (!r.rows.length) return { ok: false };
    return { ok: true, id: r.rows[0].id, tz: t.tz, utc: t.utc, source: t.source, studentLabel: fmtSlot(t.utc, t.tz), ownerLabel: fmtSlot(t.utc, OWNER_TZ) };
  }

  // Essai demandé en plus d'une inscription à un cours. Renvoie null (pas demandé / non éligible) ou { ok, ... }.
  async function recordFreeTrial(student, courseType, body) {
    if (!body || !body.trial_requested) return null;
    if (!TRIAL_COURSES.includes(courseType)) return null;
    const t = parseTrial(body);
    if (!t) return { ok: false };
    return insertTrial(student.id, courseType, t);
  }

  const waLinkTo = (digits, text) =>
    'https://wa.me/' + (digits || '') + '?text=' + encodeURIComponent(text).replace(/'/g, '%27');
  function waDigitsOf(raw) {
    const t = String(raw || '').trim();
    const d = /^(\+|00)/.test(t) ? t.replace(/\D/g, '').replace(/^00/, '') : '';
    return d.length >= 8 && d.length <= 15 ? d : '';
  }
  // Messages WhatsApp prêts à envoyer à l'élève (le gérant les relit avant d'envoyer).
  // trialOnly = élève venu seulement pour l'essai (pas encore de cours) : on lui rappelle où choisir son cours.
  function trialMessages(prenom, studentLabel, trialOnly, setupUrl) {
    const appUrl = process.env.APP_URL || 'https://medinimmersion.com';
    const space = !trialOnly ? ''
      : setupUrl ? ` Pour choisir votre cours ensuite, créez votre mot de passe ici : ${setupUrl} puis connectez-vous sur ${appUrl}/espace-eleve avec votre numéro WhatsApp.`
      : ` Vous pouvez aussi vous connecter à votre espace (${appUrl}/espace-eleve) pour choisir votre cours.`;
    return {
      confirm: `Salam alaykoum ${prenom}, c'est Médin'Immersion. Votre cours gratuit de ${TRIAL_MINUTES} minutes de Coran est confirmé le ${studentLabel} (heure de votre pays). Nous vous écrirons ici avant le cours pour vous donner le lien.${space} Barakallahu fikum.`,
      decline: `Salam alaykoum ${prenom}, c'est Médin'Immersion. Merci pour votre demande de cours gratuit de ${TRIAL_MINUTES} minutes de Coran. L'horaire demandé (${studentLabel}) n'est pas disponible. Pouvez-vous nous proposer un autre jour ou une autre heure ? Barakallahu fikum.`,
    };
  }

  const BTN_STYLE = 'display:inline-block;color:white;padding:10px 18px;border-radius:4px;text-decoration:none;font-weight:bold;margin:4px 8px 4px 0;font-family:sans-serif;';

  // Bloc « cours gratuit » de l'email du gérant (créneau + boutons WhatsApp Confirmer / Autre horaire).
  function ownerTrialBlockHtml(prenom, whatsapp, trial, trialOnly, setupUrl) {
    const msg = trialMessages(prenom, trial.studentLabel, trialOnly, setupUrl);
    const dg = waDigitsOf(whatsapp);
    return `
        <div style="margin-top:20px;padding:14px;border:2px solid #c9a227;border-radius:8px;font-family:sans-serif;">
          <h3 style="margin:0 0 8px 0;">🎁 Cours gratuit de ${TRIAL_MINUTES} minutes (Coran)${trialOnly ? ' : essai seulement' : ''}</h3>
          <p style="margin:4px 0;">Horaire demandé : <strong>${trial.studentLabel}</strong> (fuseau de l'élève : ${trial.tz})</p>
          <p style="margin:4px 0;">À Alger : <strong>${trial.ownerLabel}</strong></p>
          ${trial.source ? `<p style="margin:4px 0;">Source : ${trial.source}</p>` : ''}
          <p style="margin:12px 0 4px 0;">
            <a href="${waLinkTo(dg, msg.confirm)}" style="${BTN_STYLE}background:#25D366;">Confirmer ce créneau (WhatsApp)</a>
            <a href="${waLinkTo(dg, msg.decline)}" style="${BTN_STYLE}background:#8a6d1f;">Demander un autre horaire (WhatsApp)</a>
          </p>
          ${dg ? '' : `<p style="margin:4px 0;color:#888;">Numéro non international : ouvre WhatsApp, choisis l'élève puis envoie le message.</p>`}
          <p style="margin:4px 0;color:#666;font-size:0.9em;">Tu peux aussi gérer la demande dans l'espace gérant, onglet « Cours gratuits ».</p>
        </div>`;
  }

  // Adresse(s) de notification du gérant (réglable dans Espace Gérant > Notifications).
  async function ownerRecipient() {
    let to = OWNER_EMAIL;
    try {
      const s = await pool.query(`SELECT value FROM cms_content WHERE page_key = 'gerant-settings' AND field_key = 'notif_email'`);
      if (s.rows[0] && s.rows[0].value) to = s.rows[0].value;
    } catch (e) { console.error('[students/notif-email-lookup]', e.message); }
    return to;
  }

  const looksLikeEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || '').trim());
  // Lien « créer mon mot de passe » (même mécanisme que « mot de passe oublié ») : valable 45 jours
  async function createSetupToken(studentId) {
    try {
      const token = crypto.randomBytes(48).toString('hex');
      await pool.query('INSERT INTO password_reset_tokens (student_id, token, expires_at) VALUES ($1, $2, $3)',
        [studentId, token, new Date(Date.now() + 45 * 86400e3)]);
      return token;
    } catch (e) { console.error('[students/setup-token]', e.message); return null; }
  }
  async function setupUrlsFor(studentIds) {
    const out = {};
    if (!studentIds.length) return out;
    try {
      const r = await pool.query(
        `SELECT student_id, token FROM password_reset_tokens WHERE used = FALSE AND expires_at > NOW() AND student_id = ANY($1::int[]) ORDER BY expires_at ASC`, [studentIds]);
      for (const x of r.rows) out[x.student_id] = (process.env.APP_URL || 'https://medinimmersion.com') + '/reset-password?token=' + x.token;
    } catch (e) { /* table absente : pas de lien */ }
    return out;
  }

  // Inscription « essai gratuit seulement » : un compte sans cours, sans réservation et sans paiement.
  // Le compte reste « en attente » ; il devient actif quand le gérant confirme l'essai (voir PUT free-trials).
  async function registerTrialOnly(req, res) {
    const { kounia, whatsapp, gender, password } = req.body;
    const prenom = String(req.body.prenom || '').trim();
    const nom = String(req.body.nom || '').trim();
    const email = looksLikeEmail(req.body.email) ? String(req.body.email).trim().toLowerCase() : null;
    const t = parseTrial(req.body);
    if (!t) return res.status(400).json({ error: 'Choisissez un jour et une heure valides pour votre essai gratuit (de demain à dans 30 jours).' });
    const hasPwd = !!password && String(password).length >= 4;
    if (password && !hasPwd) return res.status(400).json({ error: 'Choisissez un mot de passe (4 caractères minimum).' });
    const fullName = (prenom + ' ' + nom).trim();

    // Sans mot de passe choisi : mot de passe aléatoire inutilisable ; l'élève le crée via le lien envoyé à la confirmation.
    const pwdHash = hashPassword(hasPwd ? String(password) : crypto.randomBytes(16).toString('hex'));
    const inserted = await pool.query(
      `INSERT INTO students (nom, prenom, kounia, whatsapp, email, gender, password_hash, validation_status, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', 'active') RETURNING id, nom, prenom, kounia, whatsapp, email, gender, validation_status`,
      [nom, prenom, kounia || null, String(whatsapp).trim(), email, ['homme', 'femme'].includes(gender) ? gender : null, pwdHash]
    );
    const student = inserted.rows[0];
    const setupToken = hasPwd ? null : await createSetupToken(student.id);
    const setupUrl = setupToken ? (process.env.APP_URL || 'https://medinimmersion.com') + '/reset-password?token=' + setupToken : '';
    const trial = await insertTrial(student.id, 'coran', t);
    if (!trial.ok) return res.status(500).json({ error: 'Erreur serveur' });

    notifyPhone(
      'Cours gratuit 20 min demande',
      `${fullName} (essai seulement) : ${trial.studentLabel} (${trial.tz}), soit ${trial.ownerLabel} à Alger${trial.source ? ', source ' + trial.source : ''}. Ouvre l'espace gérant > Cours gratuits.`
    ).catch(() => {});
    whatsappConfirm(whatsapp).catch(() => {});

    const ownerHtml = `
        <h2>Nouvelle demande d'essai gratuit — MedinImmersion</h2>
        <table style="border-collapse:collapse;font-family:sans-serif;">
          <tr><td style="padding:6px 12px;font-weight:bold;">Nom</td><td style="padding:6px 12px;">${fullName}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Kounia</td><td style="padding:6px 12px;">${kounia || '—'}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Genre</td><td style="padding:6px 12px;">${student.gender === 'femme' ? 'Sœur' : student.gender === 'homme' ? 'Frère' : '—'}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">WhatsApp</td><td style="padding:6px 12px;">${whatsapp}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Email</td><td style="padding:6px 12px;">${email || '— (non renseigné)'}</td></tr>
        </table>
        <p style="font-family:sans-serif;color:#666;">Essai seulement : pas de cours choisi, rien à payer. Son compte s'active quand tu confirmes l'essai.</p>
        ${ownerTrialBlockHtml(prenom, whatsapp, trial, true, setupUrl)}`;
    try { await sendEmail(await ownerRecipient(), 'Demande d\'essai gratuit — MedinImmersion', ownerHtml); }
    catch (e) { console.error('[students/trial-owner-email]', e.message); }

    const studentHtml = `
        <p dir="rtl" style="font-family:Amiri,serif;font-size:1.3em;text-align:center;">السلام عليكم ورحمة الله وبركاته</p>
        <p>Cher(e) <strong>${fullName}</strong>,</p>
        <p>Votre compte a bien été créé et votre demande d'essai gratuit est enregistrée.</p>
        <div style="margin:16px 0;padding:12px 14px;border:2px solid #c9a227;border-radius:8px;">
          <p style="margin:0 0 6px 0;"><strong>🎁 Votre cours gratuit de ${TRIAL_MINUTES} minutes de Coran</strong></p>
          <p style="margin:0 0 6px 0;">Horaire demandé : <strong>${trial.studentLabel}</strong> (heure de votre pays).</p>
          <p style="margin:0;">Nous vérifions la disponibilité d'un professeur et nous vous confirmons par WhatsApp, ou nous vous proposons un autre horaire. Aucun paiement n'est nécessaire.</p>
        </div>
        <p>Une fois votre essai confirmé, vous pourrez vous connecter à votre espace sur <strong>${process.env.APP_URL || 'https://medinimmersion.com'}/espace-eleve</strong> avec votre email ou votre WhatsApp et le mot de passe que vous avez choisi, pour choisir votre cours.</p>
        <p dir="rtl" style="font-family:Amiri,serif;font-size:1.3em;text-align:center;">بارك الله فيكم</p>`;
    if (email) {
      try { await sendEmail(email, 'Votre essai gratuit — MedinImmersion', studentHtml); }
      catch (e) { console.error('[students/trial-student-email]', e.message); }
    }

    console.log('[student] Essai seul:', fullName, whatsapp);
    return res.json({ success: true, trial_only: true, password_set: hasPwd, student, free_trial: { id: trial.id, label: trial.studentLabel } });
  }

  function calcPrice(courseType, hours, format) {
    const hMap = PRICING[courseType];
    if (!hMap || !hMap[hours]) return null;
    const idx = format === 'binome' ? 1 : format === 'groupe' ? 2 : 0;
    return hMap[hours][idx];
  }

  // POST /api/students — Register new student
  router.post('/api/students', async (req, res) => {
    try {
      const { nom, prenom, kounia, whatsapp, email, gender, course_type, hours, format, password } = req.body;
      const trialOnlyReq = req.body.trial_only === true;
      // Essai gratuit seul : seuls le prénom et le WhatsApp sont obligatoires (nom, email, mot de passe : facultatifs)
      if (trialOnlyReq) {
        if (!prenom || !whatsapp) return res.status(400).json({ error: 'Prénom et WhatsApp requis' });
        if (String(whatsapp).replace(/\D/g, '').length < 8 || !/^\s*(\+|00)/.test(String(whatsapp))) return res.status(400).json({ error: 'Indiquez votre numéro WhatsApp avec l\'indicatif du pays (ex. +221 77 000 00 00).' });
      } else if (!nom || !prenom || !whatsapp || !email) {
        return res.status(400).json({ error: 'Nom, prénom, WhatsApp et email sont requis' });
      }

      // Unique WhatsApp
      // Compte déjà créé pour un essai gratuit (aucune réservation) : on indique où choisir son cours.
      const noCourseHint = async (studentId) => {
        try {
          const b = await pool.query('SELECT 1 FROM bookings WHERE student_id = $1 LIMIT 1', [studentId]);
          return b.rows.length ? '' : ' Vous avez déjà un compte : connectez-vous à votre espace pour choisir votre cours (si votre essai gratuit est confirmé ; « Mot de passe oublié » si vous n\'en avez pas encore), ou contactez-nous.';
        } catch (e) { return ''; }
      };
      const waCheck = await pool.query('SELECT id FROM students WHERE REPLACE(REPLACE(whatsapp, $1, $2), $3, $4) = REPLACE(REPLACE($5, $1, $2), $3, $4)',
        ['+', '', ' ', '', whatsapp]);
      if (waCheck.rows.length > 0) {
        return res.status(409).json({ error: 'Ce numéro WhatsApp est déjà utilisé.' + await noCourseHint(waCheck.rows[0].id) });
      }

      // Unique email
      const emailCheck = (email && String(email).trim())
        ? await pool.query('SELECT id FROM students WHERE LOWER(email) = LOWER($1)', [String(email).trim()])
        : { rows: [] };
      if (emailCheck.rows.length > 0) {
        return res.status(409).json({ error: 'Cet email est déjà utilisé.' + await noCourseHint(emailCheck.rows[0].id) });
      }

      // « Essai gratuit seulement » : compte sans cours ni paiement (voir registerTrialOnly)
      if (req.body.trial_only) return await registerTrialOnly(req, res);

      if (!course_type || !hours || !format) {
        return res.status(400).json({ error: 'Type de cours, heures et format requis' });
      }

      const price = calcPrice(course_type, parseInt(hours), format);
      if (price === null) return res.status(400).json({ error: 'Combinaison cours/heures non valide' });

      // Utilise le mot de passe choisi par l'élève, sinon en génère un temporaire
      const tempPassword = (password && password.length >= 4) ? password : crypto.randomBytes(8).toString('base64').replace(/[^a-zA-Z0-9]/g, 'x').substring(0, 10);
      const passwordHash = hashPassword(tempPassword);

      const result = await pool.query(
        `INSERT INTO students (nom, prenom, kounia, whatsapp, email, gender, password_hash, validation_status, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', 'active') RETURNING *`,
        [nom.trim(), prenom.trim(), kounia || null, whatsapp.trim(), email.trim().toLowerCase(), gender || null, passwordHash]
      );

      const student = result.rows[0];

      // Create booking
      const booking = await pool.query(
        `INSERT INTO bookings (student_id, course_type, hours, format, price_euros, status, payment_status)
         VALUES ($1, $2, $3, $4, $5, 'pending', 'unpaid') RETURNING *`,
        [student.id, course_type, parseInt(hours), format, price]
      );

      // Offre « 20 minutes de Coran gratuites » (ne bloque jamais l'inscription)
      let trial = null;
      try { trial = await recordFreeTrial(student, course_type, req.body); }
      catch (e) { console.error('[students/free-trial]', e.message); }
      if (trial && !trial.ok) trial = null;

      // Notification push sur le téléphone (sans numéro ni email de l'élève : ils passent par un serveur tiers)
      notifyPhone(
        'Nouvelle inscription',
        `${prenom} ${nom} - ${courseLabels[course_type] || course_type}, ${hours}h, ${formatLabels[format] || format} - ${price} EUR`
      ).catch(() => {});
      if (trial) {
        notifyPhone(
          'Cours gratuit 20 min demande',
          `${prenom} ${nom} : ${trial.studentLabel} (${trial.tz}), soit ${trial.ownerLabel} à Alger${trial.source ? ', source ' + trial.source : ''}. Ouvre l'espace gérant > Cours gratuits.`
        ).catch(() => {});
      }

      // Confirmation WhatsApp à l'élève (ne bloque jamais l'inscription)
      whatsappConfirm(whatsapp).catch(() => {});

      // Send owner notification email — utilise l'email configuré dans Espace Gérant > Notifications, sinon OWNER_EMAIL par défaut
      let notifTo = OWNER_EMAIL;
      try {
        const notifSetting = await pool.query(
          `SELECT value FROM cms_content WHERE page_key = 'gerant-settings' AND field_key = 'notif_email'`
        );
        if (notifSetting.rows[0]?.value) notifTo = notifSetting.rows[0].value;
      } catch (e) { console.error('[students/notif-email-lookup]', e.message); }

      // Liens WhatsApp en un clic pour le gérant (aucune API : le lien wa.me ouvre WhatsApp avec le message déjà écrit).
      // Le numéro de l'élève reste dans l'email uniquement, jamais dans la notification push.
      const courseTxt = courseLabels[course_type] || course_type;
      const formatTxt = formatLabels[format] || format;
      const waTrim = String(whatsapp || '').trim();
      const waDigits = /^(\+|00)/.test(waTrim) ? waTrim.replace(/\D/g, '').replace(/^00/, '') : '';
      const waLink = (base, text) => base + '?text=' + encodeURIComponent(text).replace(/'/g, '%27');
      const waStudentUrl = (waDigits.length >= 8 && waDigits.length <= 15)
        ? waLink('https://wa.me/' + waDigits, `Salam alaykoum ${prenom}, c'est Médin'Immersion. Nous avons bien reçu votre inscription (${courseTxt}, ${formatTxt}, ${hours}h). N'hésitez pas à nous écrire ici pour toute question.`)
        : null;
      const waTeacherUrl = waLink('https://wa.me/', `Nouvel élève : ${prenom} ${nom}\nCours : ${courseTxt}, ${formatTxt}, ${hours}h\nWhatsApp : ${waTrim}`);
      const btnStyle = 'display:inline-block;color:white;padding:10px 18px;border-radius:4px;text-decoration:none;font-weight:bold;margin:4px 8px 4px 0;font-family:sans-serif;';

      const ownerHtml = `
        <h2>Nouvelle inscription MedinImmersion</h2>
        <table style="border-collapse:collapse;font-family:sans-serif;">
          <tr><td style="padding:6px 12px;font-weight:bold;">Nom</td><td style="padding:6px 12px;">${prenom} ${nom}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Kounia</td><td style="padding:6px 12px;">${kounia || '—'}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">WhatsApp</td><td style="padding:6px 12px;">${whatsapp}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Email</td><td style="padding:6px 12px;">${email}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Cours</td><td style="padding:6px 12px;">${course_type}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Format</td><td style="padding:6px 12px;">${formatLabels[format] || format}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Heures</td><td style="padding:6px 12px;">${hours}h</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Montant</td><td style="padding:6px 12px;">${price}€</td></tr>
        </table>
        <p style="margin-top:16px;">
          ${waStudentUrl
            ? `<a href="${waStudentUrl}" style="${btnStyle}background:#25D366;">Écrire à l'élève sur WhatsApp</a>`
            : `<span style="font-family:sans-serif;color:#888;">Numéro non international : écris-lui directement depuis WhatsApp.</span>`}
          <a href="${waTeacherUrl}" style="${btnStyle}background:#0b6e4f;">Transmettre au professeur (WhatsApp)</a>
        </p>
        ${trial ? ownerTrialBlockHtml(prenom, whatsapp, trial, false) : ''}
      `;
      await sendEmail(notifTo, 'Nouvelle inscription — MedinImmersion', ownerHtml);

      // Send student confirmation email
      const studentHtml = `
        <p dir="rtl" style="font-family:Amiri,serif;font-size:1.3em;text-align:center;">السلام عليكم ورحمة الله وبركاته</p>
        <p>Cher(e) <strong>${prenom} ${nom}</strong>,</p>
        <p>Votre inscription a bien été enregistrée.</p>
        <table style="border-collapse:collapse;font-family:sans-serif;margin:16px 0;">
          <tr><td style="padding:6px 12px;font-weight:bold;">Cours</td><td style="padding:6px 12px;">${courseLabels[course_type] || course_type}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Format</td><td style="padding:6px 12px;">${formatLabels[format] || format}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Heures</td><td style="padding:6px 12px;">${hours}h</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Montant</td><td style="padding:6px 12px;">${price}€ + ${ENROLLMENT_FEE}€ frais d'inscription</td></tr>
        </table>
        ${trial ? `<div style="margin:16px 0;padding:12px 14px;border:2px solid #c9a227;border-radius:8px;">
          <p style="margin:0 0 6px 0;"><strong>🎁 Votre cours gratuit de ${TRIAL_MINUTES} minutes de Coran</strong></p>
          <p style="margin:0 0 6px 0;">Horaire demandé : <strong>${trial.studentLabel}</strong> (heure de votre pays).</p>
          <p style="margin:0;">Nous vérifions la disponibilité d'un professeur et nous vous confirmons par WhatsApp, ou nous vous proposons un autre horaire. Aucun paiement n'est nécessaire pour ce cours gratuit ; le paiement ci-dessous concerne vos cours réguliers.</p>
        </div>` : ''}
        <p>Choisissez votre mode de paiement :</p>
        <p style="text-align:center;">
          <a href="${PAYPAL_LINK}" style="display:inline-block;background:#003087;color:white;padding:12px 24px;border-radius:4px;text-decoration:none;font-weight:bold;">Payer via PayPal</a>
        </p>
        <p>PayPal : <strong>${OWNER_EMAIL}</strong></p>
        <p>Votre compte a été créé avec mot de passe temporaire : <code>${tempPassword}</code><br>
        Connectez-vous sur <strong>${process.env.APP_URL || 'https://medinimmersion.com'}/espace-eleve.html</strong> avec votre WhatsApp ou email + ce mot de passe.</p>
        <p dir="rtl" style="font-family:Amiri,serif;font-size:1.3em;text-align:center;">بارك الله فيكم</p>
      `;
      await sendEmail(email, 'Confirmation d inscription — MedinImmersion', studentHtml);

      console.log('[student] Registered:', prenom, nom, whatsapp, course_type, hours + 'h');
      res.json({ success: true, student, booking: booking.rows[0], temp_password: tempPassword,
        free_trial: trial ? { id: trial.id, label: trial.studentLabel } : null });
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'Numéro WhatsApp ou email déjà utilisé.' });
      console.error('[student/register]', err); res.status(500).json({ error: 'Erreur serveur' });
    }
  });

  // GET /api/students/:id — get student data (student self or admin)
  // GET /api/students (liste) — élèves attribués au professeur connecté, avec heures
  router.get('/api/students', async (req, res) => {
    try {
      const tok = req.headers['x-teacher-token'] || (req.headers.authorization||'').replace('Bearer ','');
      const teacherId = tok && opts.teacherTokens ? (opts.teacherTokens.get(tok)||{}).id : null;
      const isAdmin = req.headers['x-admin-token'] || req.headers['x-gerant-token'];
      if (!teacherId && !isAdmin) return res.status(401).json({ error: 'Non autorisé' });

      const where = teacherId ? 'WHERE tsa.teacher_id = $1' : '';
      const params = teacherId ? [teacherId] : [];
      const r = await pool.query(`
        SELECT s.id, s.nom, s.prenom, s.kounia, s.whatsapp, s.email, s.gender, s.status, s.validation_status,
               COALESCE(sp.niveau,1) AS niveau,
               b.course_type, b.format, COALESCE(b.hours,0) AS hours_total,
               COALESCE((SELECT SUM(hours_done) FROM course_sessions cs WHERE cs.student_id = s.id AND cs.status IN ('done','effectue','completed')),0) AS hours_done
        FROM teacher_student_assignments tsa
        JOIN students s ON s.id = tsa.student_id
        LEFT JOIN student_progression sp ON sp.student_id = s.id
        LEFT JOIN LATERAL (SELECT course_type, format, hours FROM bookings WHERE student_id = s.id ORDER BY created_at DESC LIMIT 1) b ON true
        ${where}
        ORDER BY s.nom, s.prenom
      `, params);
      const rows = r.rows.map(s => ({
        ...s,
        remaining_hours: Math.max(0, Number(s.hours_total||0) - Number(s.hours_done||0)),
        level: s.niveau
      }));
      res.json(rows);
    } catch (err) { console.error('[students/list]', err.message); res.status(500).json({ error: 'Erreur serveur' }); }
  });

  router.get('/api/students/:id', async (req, res) => {
    try {
      const studentId = parseInt(req.params.id);
      const token = req.headers['x-student-token'];
      const isSelf = token && opts.studentTokens && opts.studentTokens.get(token)?.id === studentId;
      const isAdmin = req.headers['x-admin-token'] || req.headers['x-gerant-token'];

      if (!isSelf && !isAdmin) return res.status(403).json({ error: 'Accès non autorisé' });

      const student = await pool.query(
        `SELECT id, nom, prenom, kounia, whatsapp, email, gender, status, validation_status, created_at
         FROM students WHERE id = $1`, [studentId]
      );
      if (!student.rows.length) return res.status(404).json({ error: 'Élève non trouvé' });

      const bookings = await pool.query(
        `SELECT id, course_type, hours, format, price_euros, status, payment_status, created_at
         FROM bookings WHERE student_id = $1 ORDER BY created_at DESC`, [studentId]
      );

      res.json({ student: student.rows[0], bookings: bookings.rows });
    } catch (err) { console.error('[student/get]', err); res.status(500).json({ error: 'Erreur serveur' }); }
  });

  // POST /api/students/logout — invalidate token
  router.post('/api/students/logout', requireStudentAuth, (req, res) => {
    const token = req.headers['x-student-token'];
    if (token) opts.studentTokens.delete(token);
    res.json({ success: true });
  });

  // POST /api/admin/students/:id/change-password
  router.post('/api/admin/students/:id/change-password', requireAdmin, async (req, res) => {
    try {
      const { new_password } = req.body;
      if (!new_password || new_password.length < 6) return res.status(400).json({ error: 'Le mot de passe doit contenir au moins 6 caractères' });

      const hash = hashPassword(new_password);
      await pool.query('UPDATE students SET password_hash = $1, updated_at = NOW() WHERE id = $2', [hash, parseInt(req.params.id)]);
      res.json({ success: true });
    } catch (err) { console.error('[admin/change-pw]', err); res.status(500).json({ error: 'Erreur serveur' }); }
  });

  // ── Espace gérant : demandes de cours gratuit (20 min de Coran) ──────────────────────────────────
  // GET /api/admin/free-trials — liste (en attente d'abord), avec les liens WhatsApp déjà écrits
  router.get('/api/admin/free-trials', requireAdmin, async (req, res) => {
    try {
      await ensureTrialTable();
      const r = await pool.query(
        `SELECT t.id, t.student_id, t.status, t.course_type, t.slot_date, t.slot_time, t.tz, t.source, t.created_at,
                EXTRACT(EPOCH FROM t.starts_at) * 1000 AS starts_ms,
                s.prenom, s.nom, s.kounia, s.whatsapp, s.email,
                (SELECT COUNT(*) FROM bookings b WHERE b.student_id = s.id) AS n_bookings
           FROM free_trials t JOIN students s ON s.id = t.student_id
          ORDER BY (t.status = 'pending') DESC, t.starts_at ASC LIMIT 200`);
      const setupUrls = await setupUrlsFor(r.rows.filter(t => Number(t.n_bookings) === 0).map(t => t.student_id));
      const items = r.rows.map(t => {
        const ms = Math.round(Number(t.starts_ms));
        const tz = validTz(t.tz) ? t.tz : 'Europe/Paris';
        const studentLabel = fmtSlot(ms, tz);
        const trialOnly = Number(t.n_bookings) === 0;
        const msg = trialMessages(t.prenom, studentLabel, trialOnly, trialOnly ? setupUrls[t.student_id] : '');
        const dg = waDigitsOf(t.whatsapp);
        return {
          id: t.id, status: t.status, course_type: t.course_type, tz, source: t.source, created_at: t.created_at, trial_only: trialOnly,
          prenom: t.prenom, nom: t.nom, kounia: t.kounia, whatsapp: t.whatsapp, email: t.email,
          student_label: studentLabel, owner_label: fmtSlot(ms, OWNER_TZ), starts_ms: ms,
          wa_confirm: waLinkTo(dg, msg.confirm), wa_decline: waLinkTo(dg, msg.decline),
        };
      });
      res.json(items);
    } catch (err) { console.error('[admin/free-trials]', err); res.status(500).json({ error: 'Erreur serveur' }); }
  });

  // PUT /api/admin/free-trials/:id { status: 'pending' | 'confirmed' | 'declined' }
  // « confirmed » et « declined » envoient aussi un email à l'élève (en plus du message WhatsApp du gérant).
  router.put('/api/admin/free-trials/:id', requireAdmin, async (req, res) => {
    try {
      const status = String((req.body || {}).status || '');
      if (!['pending', 'confirmed', 'declined'].includes(status)) return res.status(400).json({ error: 'Statut invalide' });
      await ensureTrialTable();
      const id = parseInt(req.params.id, 10);
      const before = await pool.query(
        `SELECT t.status, t.tz, t.student_id, EXTRACT(EPOCH FROM t.starts_at) * 1000 AS starts_ms, s.prenom, s.email, s.validation_status,
                (SELECT COUNT(*) FROM bookings b WHERE b.student_id = s.id) AS n_bookings
           FROM free_trials t JOIN students s ON s.id = t.student_id WHERE t.id = $1`, [id]);
      if (!before.rows.length) return res.status(404).json({ error: 'Demande introuvable' });
      const t = before.rows[0];
      await pool.query('UPDATE free_trials SET status = $1 WHERE id = $2', [status, id]);

      // Essai seulement (aucun cours choisi) : à la confirmation, le compte devient actif pour qu'il puisse choisir son cours.
      const trialOnly = Number(t.n_bookings) === 0;
      let activated = false;
      if (status === 'confirmed' && trialOnly && (!t.validation_status || t.validation_status === 'pending' || t.validation_status === 'en_attente')) {
        await pool.query(`UPDATE students SET validation_status = 'valide', updated_at = NOW() WHERE id = $1`, [t.student_id]);
        activated = true;
      }

      const setupUrlPut = trialOnly && status === 'confirmed' ? ((await setupUrlsFor([t.student_id]))[t.student_id] || '') : '';
      let emailed = false;
      if (status !== t.status && (status === 'confirmed' || status === 'declined') && t.email) {
        const label = fmtSlot(Math.round(Number(t.starts_ms)), validTz(t.tz) ? t.tz : 'Europe/Paris');
        const body = status === 'confirmed'
          ? `<p>Votre cours gratuit de ${TRIAL_MINUTES} minutes de Coran est <strong>confirmé</strong> le <strong>${label}</strong> (heure de votre pays).</p>
             <p>Nous vous écrirons sur WhatsApp avant le cours pour vous donner le lien.</p>
             ${trialOnly ? (setupUrlPut
               ? `<p>Pour choisir votre cours ensuite, créez d'abord votre mot de passe ici : <a href="${setupUrlPut}">créer mon mot de passe</a>, puis connectez-vous sur <strong>${process.env.APP_URL || 'https://medinimmersion.com'}/espace-eleve</strong> avec votre numéro WhatsApp.</p>`
               : `<p>Vous pouvez dès maintenant vous connecter à votre espace sur <strong>${process.env.APP_URL || 'https://medinimmersion.com'}/espace-eleve</strong> (email ou WhatsApp + le mot de passe choisi) pour choisir votre cours.</p>`) : ''}`
          : `<p>Merci pour votre demande de cours gratuit de ${TRIAL_MINUTES} minutes de Coran.</p>
             <p>L'horaire demandé (${label}) n'est malheureusement pas disponible. Répondez-nous avec un autre jour ou une autre heure, ou écrivez-nous sur WhatsApp, et nous vous confirmons dès que possible.</p>`;
        const html = `<p dir="rtl" style="font-family:Amiri,serif;font-size:1.3em;text-align:center;">السلام عليكم ورحمة الله وبركاته</p>
          <p>Cher(e) <strong>${t.prenom}</strong>,</p>${body}
          <p dir="rtl" style="font-family:Amiri,serif;font-size:1.3em;text-align:center;">بارك الله فيكم</p>`;
        try {
          emailed = !!(await sendEmail(t.email, status === 'confirmed' ? 'Votre cours gratuit est confirmé — MedinImmersion' : 'Votre cours gratuit : autre horaire — MedinImmersion', html));
        } catch (e) { console.error('[admin/free-trials/email]', e.message); }
      }
      res.json({ success: true, status, emailed, activated });
    } catch (err) { console.error('[admin/free-trials/put]', err); res.status(500).json({ error: 'Erreur serveur' }); }
  });

  // ── Espace élève : essai gratuit et « Choisir mon cours » ─────────────────────────────────────────
  // GET /api/member/free-trial — la demande d'essai de l'élève connecté (ou null)
  router.get('/api/member/free-trial', requireStudentAuth, async (req, res) => {
    try {
      await ensureTrialTable();
      const r = await pool.query(
        `SELECT status, tz, EXTRACT(EPOCH FROM starts_at) * 1000 AS starts_ms FROM free_trials WHERE student_id = $1`, [req.studentId]);
      if (!r.rows.length) return res.json(null);
      const tz = validTz(r.rows[0].tz) ? r.rows[0].tz : 'Europe/Paris';
      res.json({ status: r.rows[0].status, tz, label: fmtSlot(Math.round(Number(r.rows[0].starts_ms)), tz) });
    } catch (err) { console.error('[member/free-trial]', err); res.status(500).json({ error: 'Erreur serveur' }); }
  });

  // GET /api/member/pricing — les tarifs du serveur au format {cours:{format:{heures:prix}}} (pour « Choisir mon cours »)
  router.get('/api/member/pricing', requireStudentAuth, (req, res) => {
    const out = {};
    for (const c of Object.keys(PRICING || {})) {
      out[c] = { individual: {}, binome: {}, groupe: {} };
      for (const h of Object.keys(PRICING[c])) {
        const a = PRICING[c][h];
        if (!Array.isArray(a)) continue;
        out[c].individual[h] = a[0]; out[c].binome[h] = a[1]; out[c].groupe[h] = a[2];
      }
    }
    res.json({ pricing: out, enrollment_fee: ENROLLMENT_FEE });
  });

  // POST /api/member/choose-course { course_type, format, hours } — pour un élève qui n'a encore aucune réservation
  // (ex. venu pour l'essai gratuit). Crée la réservation, prévient le gérant, envoie le lien de paiement à l'élève.
  router.post('/api/member/choose-course', requireStudentAuth, async (req, res) => {
    try {
      const { course_type, format } = req.body || {};
      const hours = parseInt((req.body || {}).hours, 10);
      if (!course_type || !format || !hours) return res.status(400).json({ error: 'Cours, format et heures requis' });
      const price = calcPrice(course_type, hours, format);
      if (price === null) return res.status(400).json({ error: 'Combinaison cours/heures non valide' });

      const sr = await pool.query('SELECT id, nom, prenom, kounia, whatsapp, email FROM students WHERE id = $1', [req.studentId]);
      if (!sr.rows.length) return res.status(404).json({ error: 'Élève non trouvé' });
      const student = sr.rows[0];
      const has = await pool.query('SELECT 1 FROM bookings WHERE student_id = $1 LIMIT 1', [student.id]);
      if (has.rows.length) return res.status(409).json({ error: 'Vous avez déjà un cours. Contactez-nous pour ajouter des heures.' });

      const booking = await pool.query(
        `INSERT INTO bookings (student_id, course_type, hours, format, price_euros, status, payment_status)
         VALUES ($1, $2, $3, $4, $5, 'pending', 'unpaid') RETURNING *`,
        [student.id, course_type, hours, format, price]);

      const courseTxt = courseLabels[course_type] || course_type;
      const formatTxt = formatLabels[format] || format;
      notifyPhone('Cours choisi (espace eleve)',
        `${student.prenom} ${student.nom} - ${courseTxt}, ${hours}h, ${formatTxt} - ${price} EUR`).catch(() => {});

      const dg = waDigitsOf(student.whatsapp);
      const waUrl = waLinkTo(dg, `Salam alaykoum ${student.prenom}, c'est Médin'Immersion. Nous avons bien reçu votre choix (${courseTxt}, ${formatTxt}, ${hours}h). N'hésitez pas à nous écrire ici pour toute question.`);
      const ownerHtml = `
        <h2>Cours choisi depuis l'espace élève — MedinImmersion</h2>
        <table style="border-collapse:collapse;font-family:sans-serif;">
          <tr><td style="padding:6px 12px;font-weight:bold;">Nom</td><td style="padding:6px 12px;">${student.prenom} ${student.nom}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">WhatsApp</td><td style="padding:6px 12px;">${student.whatsapp}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Email</td><td style="padding:6px 12px;">${student.email}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Cours</td><td style="padding:6px 12px;">${courseTxt}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Format</td><td style="padding:6px 12px;">${formatTxt}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Heures</td><td style="padding:6px 12px;">${hours}h</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Montant</td><td style="padding:6px 12px;">${price}€ + ${ENROLLMENT_FEE}€ frais d'inscription</td></tr>
        </table>
        <p style="margin-top:16px;"><a href="${waUrl}" style="${BTN_STYLE}background:#25D366;">Écrire à l'élève sur WhatsApp</a></p>`;
      try { await sendEmail(await ownerRecipient(), 'Cours choisi — MedinImmersion', ownerHtml); }
      catch (e) { console.error('[member/choose-course/owner-email]', e.message); }

      const studentHtml = `
        <p dir="rtl" style="font-family:Amiri,serif;font-size:1.3em;text-align:center;">السلام عليكم ورحمة الله وبركاته</p>
        <p>Cher(e) <strong>${student.prenom} ${student.nom}</strong>,</p>
        <p>Votre choix de cours a bien été enregistré.</p>
        <table style="border-collapse:collapse;font-family:sans-serif;margin:16px 0;">
          <tr><td style="padding:6px 12px;font-weight:bold;">Cours</td><td style="padding:6px 12px;">${courseTxt}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Format</td><td style="padding:6px 12px;">${formatTxt}</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Heures</td><td style="padding:6px 12px;">${hours}h</td></tr>
          <tr><td style="padding:6px 12px;font-weight:bold;">Montant</td><td style="padding:6px 12px;">${price}€ + ${ENROLLMENT_FEE}€ frais d'inscription</td></tr>
        </table>
        <p>Choisissez votre mode de paiement :</p>
        <p style="text-align:center;">
          <a href="${PAYPAL_LINK}" style="display:inline-block;background:#003087;color:white;padding:12px 24px;border-radius:4px;text-decoration:none;font-weight:bold;">Payer via PayPal</a>
        </p>
        <p>PayPal : <strong>${OWNER_EMAIL}</strong></p>
        <p dir="rtl" style="font-family:Amiri,serif;font-size:1.3em;text-align:center;">بارك الله فيكم</p>`;
      try { if (student.email) await sendEmail(student.email, 'Votre cours — MedinImmersion', studentHtml); }
      catch (e) { console.error('[member/choose-course/student-email]', e.message); }

      console.log('[student] Cours choisi:', student.prenom, student.nom, course_type, hours + 'h');
      res.json({ success: true, booking: booking.rows[0], price, enrollment_fee: ENROLLMENT_FEE, paypal: PAYPAL_LINK });
    } catch (err) { console.error('[member/choose-course]', err); res.status(500).json({ error: 'Erreur serveur' }); }
  });

  return router;
};