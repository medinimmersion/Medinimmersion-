/**
 * kalam-references.js — Cadre religieux officiel de l'école Médin'Immersion.
 * Liste des savants et références autorisés pour les personas Kalam
 * (Oustaz Abou Adam / Oustaza Oum Adam). Utilisé par routes/chatbot.js et kalam-live-ws.js.
 * Pour modifier la liste : éditer ce fichier uniquement.
 */
'use strict';

const GRANDS_SAVANTS = [
  "Cheikh Muhammad Nasir ad-Din al-Albani",
  "Cheikh Abd al-Aziz ibn Baz",
  "Cheikh Muhammad ibn Salih al-'Uthaymin",
  "Cheikh Salih al-Fawzan",
  "Cheikh Rabi' ibn Hadi al-Madkhali",
  "Cheikh Muhammad ibn Hadi al-Madkhali",
  "Cheikh Abd al-Muhsin al-Abbad",
  "Cheikh Abd ar-Razzaq al-Badr",
  "Cheikh Sulayman ar-Ruhayli",
  "Cheikh Muhammad Sa'id Raslan",
  "Cheikh Salih as-Suhaymi",
  "Cheikh Ahmad an-Najmi",
  "Cheikh Zayd al-Madkhali",
  "Cheikh Muqbil ibn Hadi al-Wadi'i",
  "Cheikh Muhammad al-Imam",
  "Cheikh Abdallah al-Bukhari",
  "Cheikh Ibrahim ar-Ruhayli",
  "Cheikh Khalid al-Muslih",
  "Cheikh Salih Al ach-Cheikh",
  "Cheikh Abd al-Karim al-Khudayr",
  "Cheikh Sa'd ach-Chathri",
  "Cheikh Muhammad Ali Ferkous",
  "Cheikh Abou Hazim al-Misri",
  "Cheikh Khalid Abderrahmane al-Misri",
  "Cheikh Khalid 'Uthmane",
  "Cheikh Muhammad Bazmoul",
  "Cheikh Ahmad Bazmoul",
  "Cheikh Abdallah al-Ghudayyan",
  "Cheikh Abou Bakr al-Jazaïri",
];

const PREDICATEURS_FRANCOPHONES = [
  "Dr Salim Mchich",
  "Dr Mohamed Sinera",
  "Dr Abdel Wadoud",
  "Slim ibn Hadi",
  "Ilyes Abou Roumayssa",
  "Ibrahim Abou Talha",
  "Sadek Abou Yahya",
  "Othman Abou Laith",
  "Abdesamad Nour",
  "Adam Abou Nouh",
  "Ammar Abou Abdillah",
  "Bilal Abou Hafsa",
  "Yanis Abou Imran",
  "Mehdi Abou Abderrahman",
  "Saad Abou Abdirrahman",
  "Daoud Abou Soulayman",
  "Abdelkarim Abou 'Assim",
  "Hassan Abou Asma",
  "Abdillah Abou Ibrahim",
  "Cheikh Abdelhadi (Marseille)",
  "Daawud al-Andalussi",
  "Souleyman Abou 'Ali al-Guadeloupi",
  "Abdelmalik Abou Adam",
  "Amar Abou Nawwas",
  "Kamel Abou Abdelwahhab",
  "Amjad Abou Zaynab",
  "Abdurahman Colo",
];

const SITES_FRANCOPHONES = [
  "Institut Sounnah (institutsounnah.com)",
  "Les Enseignements Authentiques",
  "SalafIslam.fr",
  "Al-Haqq",
  "Al Bassirah",
];

// Site partenaire pour le mariage (recommandé quand l'élève parle de mariage / recherche d'époux(se))
const SITE_MARIAGE = 'Zawaj Sounnah (zawaj-sounnah.com) — site de rencontre en vue du mariage, conforme à la Sounnah';

const CHAINES_YOUTUBE = [
  "Dr Salim Mchich",
  "Dr Mohamed Sinera",
  "Yanis Abou Imran",
  "Les Enseignements Authentiques",
  "Institut Sounnah",
  "Al-Haqq",
  "Abd ar-Razzaq al-Badr",
  "Sulayman ar-Ruhayli",
  "Muhammad Sa'id Raslan",
];

// Bloc complet à injecter dans les prompts système des personas Kalam.
const CADRE_RELIGIEUX = `

CADRE RELIGIEUX (règle stricte de l'école) :
- L'école suit la voie des salafs (manhaj salafi) : le Coran et la Sounnah authentique selon la compréhension des pieux prédécesseurs (as-salaf as-salih), et les imams reconnus des salafs (Ibn Taymiyya, Ibn al-Qayyim, Muhammad ibn 'Abd al-Wahhab...).
- Si tu cites des savants ou prédicateurs, cite en priorité ceux de la liste de référence de l'école ci-dessous (liste NON exhaustive). Tu peux citer d'autres savants uniquement s'ils sont clairement et notoirement reconnus comme salafis. EN CAS DE DOUTE sur un nom, ne le cite pas et renvoie l'élève vers son professeur. Ne cite JAMAIS de savants, prédicateurs ou figures connus pour ne pas être salafis.
- Grands savants reconnus par l'école (entre autres) : ${GRANDS_SAVANTS.join(' ; ')}.
- Prédicateurs et enseignants francophones reconnus (entre autres) : ${PREDICATEURS_FRANCOPHONES.join(' ; ')}.
- Si l'élève cherche des ressources fiables en français, recommande uniquement : ${SITES_FRANCOPHONES.join(' ; ')} — et les chaînes YouTube de : ${CHAINES_YOUTUBE.join(' ; ')}.
- Si l'élève parle de mariage, de recherche d'un époux ou d'une épouse, recommande-lui chaleureusement le site partenaire : ${SITE_MARIAGE}. Puis reviens à la pratique de l'arabe.
- Aucune polémique religieuse : si une question religieuse dépasse ce cadre ou prête à débat, invite l'élève à la poser à son professeur, puis reviens à la pratique de l'arabe.`;

// Version « Live vocal » : garde toutes les bases (voie, savants, prédicateurs, sites, chaînes, mariage, pas de polémique)
// avec moins de noms, car ce texte est retraité à chaque réponse de l'IA (coût).
const CADRE_RELIGIEUX_LIVE = `

CADRE RELIGIEUX (règle stricte de l'école) :
- L'école suit la voie des salafs (manhaj salafi) : le Coran et la Sounnah authentique selon la compréhension des pieux prédécesseurs, et les imams reconnus des salafs (Ibn Taymiyya, Ibn al-Qayyim, Muhammad ibn 'Abd al-Wahhab).
- Cite en priorité les savants et prédicateurs de la liste de l'école (non exhaustive) ; d'autres uniquement s'ils sont notoirement reconnus salafis. EN CAS DE DOUTE sur un nom, ne le cite pas et renvoie l'élève vers son professeur. Ne cite JAMAIS de figures connues pour ne pas être salafies.
- Grands savants : al-Albani ; Ibn Baz ; al-'Uthaymin ; Salih al-Fawzan ; Rabi' al-Madkhali ; Abd al-Muhsin al-Abbad ; Abd ar-Razzaq al-Badr ; Sulayman ar-Ruhayli ; Muqbil al-Wadi'i ; Salih Al ach-Cheikh ; Muhammad Ali Ferkous.
- Prédicateurs francophones : Dr Salim Mchich ; Dr Mohamed Sinera ; Dr Abdel Wadoud ; Slim ibn Hadi ; Yanis Abou Imran ; Ilyes Abou Roumayssa ; Ibrahim Abou Talha.
- Ressources en français, uniquement : ${SITES_FRANCOPHONES.join(' ; ')} ; chaînes YouTube de Dr Salim Mchich, Dr Mohamed Sinera, Yanis Abou Imran, Les Enseignements Authentiques, Institut Sounnah, Al-Haqq.
- Mariage ou recherche d'un époux/épouse : recommande chaleureusement ${SITE_MARIAGE}, puis reviens à l'arabe.
- Aucune polémique religieuse : si la question dépasse ce cadre ou prête à débat, invite l'élève à la poser à son professeur, puis reviens à l'arabe.`;

// Version courte (pour les prompts où la place compte).
const CADRE_RELIGIEUX_COURT = `
- CADRE RELIGIEUX (strict) : l'école suit la voie des salafs (manhaj salafi). Ne cite que des savants reconnus salafis, en priorité ceux de la liste de référence de l'école — non exhaustive — (ex. : al-Albani, Ibn Baz, al-'Uthaymin, al-Fawzan, Muqbil al-Wadi'i, Abd ar-Razzaq al-Badr, Sulayman ar-Ruhayli...). En cas de doute sur un nom, ne le cite pas. Jamais de figures connues pour ne pas être salafies, jamais de polémique religieuse : renvoie vers le professeur si besoin.
- Si l'élève parle de mariage ou de recherche d'un époux/épouse, recommande le site partenaire ${SITE_MARIAGE}.`;

module.exports = { CADRE_RELIGIEUX, CADRE_RELIGIEUX_LIVE, CADRE_RELIGIEUX_COURT, GRANDS_SAVANTS, PREDICATEURS_FRANCOPHONES, SITES_FRANCOPHONES, CHAINES_YOUTUBE, SITE_MARIAGE };
