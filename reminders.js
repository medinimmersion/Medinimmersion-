/**
 * reminders.js — Rappel automatique 30 minutes avant chaque cours.
 *
 * Envoie un email (via sendEmail / Brevo) à chaque élève de la séance ET au professeur,
 * avec l'heure du cours (heure de Paris) et le lien Zoom du professeur.
 *
 * - Les séances viennent de scheduled_sessions (+ session_students), créées depuis l'onglet Planning du gérant.
 * - Les heures du planning sont des heures de Paris : la comparaison avec « maintenant » est faite par
 *   PostgreSQL (AT TIME ZONE 'Europe/Paris'), donc le changement d'heure été/hiver est géré tout seul.
 * - Un seul rappel par séance : la table lesson_reminders sert de verrou (PRIMARY KEY session_id).
 * - Il faut que le site soit réveillé (Render gratuit s'endort) : un ping régulier sur /api/health suffit.
 */
'use strict';

const TZ = 'Europe/Paris';
const WINDOW_MIN = 30;          // on rappelle quand il reste 30 minutes ou moins
const TICK_MS = 60 * 1000;      // vérification toutes les minutes

const COURSE_LABELS = { coran: 'Coran', arabe: 'Arabe', double_immersion: 'Arabe + Coran' };

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const isEmail = (e) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(String(e || '').trim());
const cleanUrl = (u) => { const t = String(u || '').trim(); return /^https?:\/\//i.test(t) ? t : ''; };
const fullName = (o) => [o && o.prenom, o && o.nom].filter(Boolean).join(' ').trim();

function frenchDate(dateStr) {
  // dateStr = 'YYYY-MM-DD' (jour du cours à Paris). On l'affiche sans décalage de fuseau.
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('fr-FR', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC',
  });
}

function wrap(inner) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#1f2933;line-height:1.5;">
${inner}
<p style="color:#6b7280;font-size:12px;margin-top:24px;border-top:1px solid #e5e7eb;padding-top:12px;">Médin'Immersion — medinimmersion.com<br>Cet email est un rappel automatique envoyé 30 minutes avant le cours.</p>
</div>`;
}

function zoomButton(link) {
  return `<p style="margin:20px 0;"><a href="${esc(link)}" style="display:inline-block;background:#2D8CFF;color:#ffffff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:bold;">Rejoindre le cours sur Zoom</a></p>
<p style="font-size:13px;color:#6b7280;">Si le bouton ne marche pas, copiez ce lien : <br><a href="${esc(link)}">${esc(link)}</a></p>`;
}

function buildStudentEmail({ prenom, courseLabel, dateTxt, timeTxt, teacherName, zoomLink }) {
  const subject = `Rappel : votre cours commence à ${timeTxt} (heure de Paris)`;
  const hello = prenom ? `Salam alaykoum ${esc(prenom)},` : 'Salam alaykoum,';
  const zoomBlock = zoomLink
    ? zoomButton(zoomLink)
    : `<p>Le lien Zoom de votre professeur n'est pas encore renseigné : retrouvez-le dans votre espace élève sur <a href="https://medinimmersion.com/espace-eleve">medinimmersion.com</a> ou écrivez-nous.</p>`;
  const html = wrap(`<p>${hello}</p>
<p>Votre cours commence dans <strong>30 minutes</strong>.</p>
<table style="border-collapse:collapse;margin:12px 0;">
<tr><td style="padding:4px 12px 4px 0;color:#6b7280;">Cours</td><td><strong>${esc(courseLabel)}</strong></td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#6b7280;">Date</td><td><strong>${esc(dateTxt)}</strong></td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#6b7280;">Heure</td><td><strong>${esc(timeTxt)}</strong> (heure de Paris)</td></tr>
${teacherName ? `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;">Professeur</td><td><strong>${esc(teacherName)}</strong></td></tr>` : ''}
</table>
${zoomBlock}
<p>À tout à l'heure, in cha Allah.</p>`);
  const text = `${prenom ? 'Salam alaykoum ' + prenom + ',' : 'Salam alaykoum,'}\n\nVotre cours (${courseLabel}) commence dans 30 minutes : ${dateTxt} à ${timeTxt} (heure de Paris).\n${teacherName ? 'Professeur : ' + teacherName + '\n' : ''}${zoomLink ? 'Lien Zoom : ' + zoomLink : "Lien Zoom : à retrouver dans votre espace élève (https://medinimmersion.com/espace-eleve)."}\n\nÀ tout à l'heure, in cha Allah.`;
  return { subject, html, text };
}

function buildTeacherEmail({ prenom, courseLabel, dateTxt, timeTxt, studentNames, zoomLink }) {
  const subject = `Rappel : cours à ${timeTxt} (heure de Paris) — ${studentNames.length === 1 ? studentNames[0] : studentNames.length + ' élèves'}`;
  const hello = prenom ? `Salam alaykoum ${esc(prenom)},` : 'Salam alaykoum,';
  const list = studentNames.length
    ? `<ul style="margin:6px 0 12px 18px;padding:0;">${studentNames.map(n => `<li>${esc(n)}</li>`).join('')}</ul>`
    : '<p style="color:#b45309;">Aucun élève n\'est rattaché à cette séance.</p>';
  const zoomBlock = zoomLink
    ? zoomButton(zoomLink)
    : `<p style="color:#b45309;">Votre lien Zoom n'est pas renseigné dans votre espace professeur : ajoutez-le pour que vos élèves puissent le recevoir.</p>`;
  const html = wrap(`<p>${hello}</p>
<p>Vous avez un cours dans <strong>30 minutes</strong>.</p>
<table style="border-collapse:collapse;margin:12px 0;">
<tr><td style="padding:4px 12px 4px 0;color:#6b7280;">Cours</td><td><strong>${esc(courseLabel)}</strong></td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#6b7280;">Date</td><td><strong>${esc(dateTxt)}</strong></td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#6b7280;">Heure</td><td><strong>${esc(timeTxt)}</strong> (heure de Paris)</td></tr>
</table>
<p style="margin-bottom:0;">Élève(s) :</p>
${list}
${zoomBlock}`);
  const text = `${prenom ? 'Salam alaykoum ' + prenom + ',' : 'Salam alaykoum,'}\n\nVous avez un cours dans 30 minutes (${courseLabel}) : ${dateTxt} à ${timeTxt} (heure de Paris).\nÉlève(s) : ${studentNames.join(', ') || 'aucun'}\n${zoomLink ? 'Lien Zoom : ' + zoomLink : 'Votre lien Zoom n\'est pas renseigné dans votre espace professeur.'}`;
  return { subject, html, text };
}

// Séances qui commencent dans les 30 prochaines minutes (heure de Paris) et pas encore rappelées.
const DUE_SQL = `
  SELECT ss.id, ss.course_type, ss.teacher_id,
         to_char(ss.session_date::date, 'YYYY-MM-DD') AS d,
         to_char(ss.time_start::time, 'HH24:MI')      AS hm,
         t.prenom AS t_prenom, t.nom AS t_nom, t.email AS t_email, t.zoom_link AS t_zoom
  FROM scheduled_sessions ss
  LEFT JOIN course_schedules cs ON cs.id = ss.schedule_id
  LEFT JOIN teachers t ON t.id = COALESCE(ss.teacher_id, cs.teacher_id)
  WHERE COALESCE(ss.status, '') <> 'cancelled'
    AND COALESCE(ss.seance_statut, '') NOT IN ('reporte', 'effectue')
    AND ss.session_date::date BETWEEN (now() AT TIME ZONE '${TZ}')::date - 1
                                  AND (now() AT TIME ZONE '${TZ}')::date + 1
    AND ((ss.session_date::date + ss.time_start::time) AT TIME ZONE '${TZ}') >  now()
    AND ((ss.session_date::date + ss.time_start::time) AT TIME ZONE '${TZ}') <= now() + interval '${WINDOW_MIN} minutes'
    AND NOT EXISTS (SELECT 1 FROM lesson_reminders lr WHERE lr.session_id = ss.id)
  ORDER BY ss.session_date, ss.time_start`;

async function runOnce(pool, sendEmail) {
  const due = await pool.query(DUE_SQL);
  for (const s of due.rows) {
    // Verrou : un seul rappel par séance, même si deux instances tournent en même temps.
    const claim = await pool.query(
      'INSERT INTO lesson_reminders (session_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING session_id', [s.id]);
    if (!claim.rows.length) continue;

    try {
      const st = await pool.query(
        `SELECT st.id, st.prenom, st.nom, st.email
           FROM session_students sst JOIN students st ON st.id = sst.student_id
          WHERE sst.session_id = $1`, [s.id]);
      const students = st.rows;
      const courseLabel = COURSE_LABELS[s.course_type] || s.course_type || 'Cours';
      const dateTxt = frenchDate(s.d);
      const timeTxt = s.hm.replace(':', 'h');
      const zoomLink = cleanUrl(s.t_zoom);
      const teacherName = fullName({ prenom: s.t_prenom, nom: s.t_nom });

      const jobs = [];
      for (const stu of students) {
        if (!isEmail(stu.email)) { console.log(`[rappel] séance ${s.id}: élève #${stu.id} sans email valide, ignoré`); continue; }
        const m = buildStudentEmail({ prenom: stu.prenom, courseLabel, dateTxt, timeTxt, teacherName, zoomLink });
        jobs.push(sendEmail(stu.email.trim(), m.subject, m.html, m.text));
      }
      if (isEmail(s.t_email)) {
        const m = buildTeacherEmail({
          prenom: s.t_prenom, courseLabel, dateTxt, timeTxt, zoomLink,
          studentNames: students.map(x => fullName(x) || 'Élève'),
        });
        jobs.push(sendEmail(s.t_email.trim(), m.subject, m.html, m.text));
      } else if (s.teacher_id) {
        console.log(`[rappel] séance ${s.id}: professeur sans email valide, ignoré`);
      }

      const results = await Promise.all(jobs);
      const sent = results.filter(r => r === true).length;
      if (jobs.length && sent === 0) {
        // Aucun envoi n'a abouti (Brevo en panne ?) : on libère le verrou pour réessayer à la minute suivante.
        await pool.query('DELETE FROM lesson_reminders WHERE session_id = $1', [s.id]);
        console.error(`[rappel] séance ${s.id}: aucun email parti, nouvel essai à la prochaine vérification`);
      } else {
        console.log(`[rappel] séance ${s.id} (${s.d} ${s.hm} Paris): ${sent}/${jobs.length} email(s) envoyé(s)`);
      }
    } catch (err) {
      await pool.query('DELETE FROM lesson_reminders WHERE session_id = $1', [s.id]).catch(() => {});
      console.error(`[rappel] séance ${s.id}: erreur`, err.message);
    }
  }
}

function start(pool, sendEmail) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runOnce(pool, sendEmail); }
    catch (err) { console.error('[rappel] erreur:', err.message); }
    finally { running = false; }
  };

  (async () => {
    try {
      await pool.query(`CREATE TABLE IF NOT EXISTS lesson_reminders (
        session_id INTEGER PRIMARY KEY,
        sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
      console.log('[rappel] rappels 30 min avant le cours : actifs (heure de Paris)');
      setTimeout(tick, 15 * 1000);          // rattrapage rapide au réveil du site
      setInterval(tick, TICK_MS);
    } catch (err) {
      console.error('[rappel] non démarré:', err.message);
    }
  })();
}

module.exports = { start, runOnce, buildStudentEmail, buildTeacherEmail, DUE_SQL };
