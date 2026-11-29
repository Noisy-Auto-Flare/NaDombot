const logger = require('./logger');
const { Op } = require('sequelize');
const { Class, Track, Subgroup, UserProfile, User } = require('../models');

/**
 * Получить профиль пользователя.
 * `options.strict` — не глотать ошибки БД: пробросить их вызывающему,
 * чтобы вид не показывал ложное «нет профиля»/«пусто».
 * @param {number|string} userId - Telegram user id
 * @param {{strict?: boolean}} [options]
 * @returns {Promise<import('../models/UserProfile')|null>}
 */
async function getUserProfile(userId, options = {}) {
  const strict = !!(options && options.strict);
  if (userId == null) return null;
  try {
    let profile = await UserProfile.findByPk(userId);
    if (!profile) {
      // fallback for string/BIGINT mismatch
      try {
        profile = await UserProfile.findByPk(String(userId));
      } catch (e) {
        logger.error('getUserProfile fallback', e.message || e);
        if (strict) throw e;
        profile = null;
      }
    }
    return profile || null;
  } catch (e) {
    logger.error('getUserProfile', e.message || e);
    if (strict) throw e;
    return null;
  }
}

/**
 * Сохранить профиль пользователя + денормализация в User.
 * scope: 'own' (дефолт для новых) | 'all' (наблюдатель); при update без scope —
 * сохраняется существующий (pre-P2 строки без колонки → 'own' через backfill).
 * @param {number|string} userId
 * @param {{classId:string, trackId:string|null, subgroupId:string|null, scope?:string}} data
 * @returns {Promise<import('../models/UserProfile')>}
 */
async function setUserProfile(userId, { classId, trackId, subgroupId, scope }) {
  const normClassId = typeof classId === 'string' ? classId.trim() : classId;
  const normTrackId = trackId != null && String(trackId).trim() ? String(trackId).trim() : null;
  const normSubgroupId = subgroupId != null && String(subgroupId).trim() ? String(subgroupId).trim() : null;
  // treat literal string "null" as null (from callback_data)
  const finalTrackId = normTrackId === 'null' ? null : normTrackId;
  const finalSubgroupId = normSubgroupId === 'null' ? null : normSubgroupId;

  let existing = null;
  try {
    existing = await UserProfile.findByPk(userId);
    if (!existing) existing = await UserProfile.findByPk(String(userId));
  } catch (_e) {
    existing = null;
  }

  const version = existing ? (existing.version || 1) + 1 : 1;

  // scope: явный валидный → он; иначе сохранить существующий; иначе 'own'
  let finalScope = 'own';
  if (scope === 'all' || scope === 'own') {
    finalScope = scope;
  } else if (existing && (existing.scope === 'all' || existing.scope === 'own')) {
    finalScope = existing.scope;
  }

  // upsert UserProfile
  try {
    await UserProfile.upsert({
      userId,
      classId: normClassId,
      trackId: finalTrackId,
      subgroupId: finalSubgroupId,
      scope: finalScope,
      version
    });
  } catch (e) {
    logger.error('setUserProfile upsert', e.message || e);
    // fallback: create or update manually
    if (existing) {
      await existing.update({
        classId: normClassId,
        trackId: finalTrackId,
        subgroupId: finalSubgroupId,
        scope: finalScope,
        version
      });
    } else {
      await UserProfile.create({
        userId,
        classId: normClassId,
        trackId: finalTrackId,
        subgroupId: finalSubgroupId,
        scope: finalScope,
        version
      });
    }
  }

  // денормализация в User (не блокирует если User нет — findOrCreate)
  try {
    const [user] = await User.findOrCreate({
      where: { userId },
      defaults: {
        userId,
        firstName: 'unknown',
        classId: normClassId,
        trackId: finalTrackId,
        subgroupId: finalSubgroupId
      }
    });
    if (user) {
      await user.update({ classId: normClassId, trackId: finalTrackId, subgroupId: finalSubgroupId });
    }
  } catch (e) {
    // User may not exist yet — try direct update, ignore error
    try {
      await User.update(
        { classId: normClassId, trackId: finalTrackId, subgroupId: finalSubgroupId },
        { where: { userId } }
      );
    } catch (_e2) {
      logger.error('setUserProfile User denorm', e.message || e);
    }
  }

  return getUserProfile(userId);
}

/**
 * Список доступных классов.
 * @returns {Promise<Array<import('../models/Class')>>}
 */
async function getAvailableClasses() {
  try {
    return await Class.findAll({
      where: { enabled: true },
      order: [
        ['grade', 'ASC'],
        ['letter', 'ASC']
      ]
    });
  } catch (e) {
    logger.error('getAvailableClasses', e.message || e);
    return [];
  }
}

/**
 * Список треков для класса.
 * @param {string} classId
 * @returns {Promise<Array<import('../models/Track')>>}
 */
async function getAvailableTracks(classId) {
  if (!classId) return [];
  try {
    // grade<10 → skip (нет профилей)
    let grade = null;
    try {
      const cls = await Class.findByPk(classId);
      if (cls && cls.grade != null) grade = Number(cls.grade);
      else {
        const parsed = parseInt(String(classId), 10);
        if (!Number.isNaN(parsed)) grade = parsed;
      }
    } catch (_e) {
      grade = null;
    }
    if (grade != null && grade < 10) return [];
    const tracks = await Track.findAll({ where: { classId }, order: [['name', 'ASC']] });
    return tracks || [];
  } catch (e) {
    logger.error('getAvailableTracks', e.message || e);
    return [];
  }
}

/**
 * Список подгрупп по предмету (P1 v2).
 * Подгруппа с `subject=null` годится для любого предмета — попадает в любой список.
 * @param {string} [subject='английский']
 * @param {string|null} [classId=null]
 * @returns {Promise<Array<import('../models/Subgroup')>>}
 */
async function getAvailableSubgroups(subject = 'английский', classId = null) {
  const { subjectsMatch } = require('./subjectNormalizer');
  const subj = typeof subject === 'string' ? subject.trim() : 'английский';
  try {
    const where = { active: true };
    if (classId) where[Op.or] = [{ classId: null }, { classId }];
    const all = await Subgroup.findAll({ where, order: [['teacher', 'ASC']] });
    // subject=null → любой предмет; иначе subjectsMatch (регистр/ё/первое слово)
    return (all || []).filter((s) => {
      if (s.subject == null || String(s.subject).trim() === '') return true;
      return subjectsMatch(s.subject, subj);
    });
  } catch (e) {
    logger.error('getAvailableSubgroups', e.message || e);
    return [];
  }
}

/**
 * Переключить персональный охват пользователя (P2 §3.1).
 * @param {number|string} userId
 * @param {'own'|'all'} scope
 * @returns {Promise<import('../models/UserProfile')|null>} null если профиля нет
 */
async function setUserScope(userId, scope) {
  if (scope !== 'all' && scope !== 'own') throw new Error('SCOPE_INVALID');
  const profile = await getUserProfile(userId);
  if (!profile) return null;
  try {
    await profile.update({ scope, version: (profile.version || 1) + 1 });
  } catch (e) {
    logger.error('setUserScope update', e.message || e);
    await UserProfile.update({ scope }, { where: { userId } });
  }
  return getUserProfile(userId);
}

module.exports = {
  getUserProfile,
  setUserProfile,
  setUserScope,
  getAvailableClasses,
  getAvailableTracks,
  getAvailableSubgroups
};
