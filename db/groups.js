'use strict';
/**
 * db/groups.js — requis par routes/groups-teacher.js
 *
 * syncGroupsFromSchedules(pool) : version simple. Elle ne crée aucun groupe
 * automatiquement à partir des cours ; les groupes déjà créés (par le gérant ou
 * un professeur) s'affichent normalement avec leurs membres.
 */

async function syncGroupsFromSchedules(pool) {
  return;
}

module.exports = { syncGroupsFromSchedules };
