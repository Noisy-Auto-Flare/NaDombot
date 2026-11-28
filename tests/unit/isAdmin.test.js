/**
 * P0: нормализация ADMIN_ID и fail-closed проверка прав.
 * ADMIN_ID обрезается по краям; пустой/отсутствующий → доступа нет.
 */

'use strict';

const { isAdmin } = require('../../src/middleware/isAdmin');

const ORIGINAL_ADMIN_ID = process.env.ADMIN_ID;

function ctxWithId(id, extra = {}) {
  return { from: { id, ...extra } };
}

afterEach(() => {
  if (ORIGINAL_ADMIN_ID === undefined) delete process.env.ADMIN_ID;
  else process.env.ADMIN_ID = ORIGINAL_ADMIN_ID;
});

describe('isAdmin — нормализация ADMIN_ID', () => {
  test('ADMIN_ID с пробелами по краям совпадает с числовым id', () => {
    process.env.ADMIN_ID = '  12345  ';
    expect(isAdmin(ctxWithId(12345))).toBe(true);
    expect(isAdmin(ctxWithId('12345'))).toBe(true);
  });

  test('пустой/пробельный ADMIN_ID → false даже при совпадающем id', () => {
    process.env.ADMIN_ID = '   ';
    expect(isAdmin(ctxWithId(12345))).toBe(false);
    process.env.ADMIN_ID = '';
    expect(isAdmin(ctxWithId(12345))).toBe(false);
  });

  test('отсутствующий ADMIN_ID → false', () => {
    delete process.env.ADMIN_ID;
    expect(isAdmin(ctxWithId(12345))).toBe(false);
  });

  test('чужой id → false', () => {
    process.env.ADMIN_ID = '12345';
    expect(isAdmin(ctxWithId(99999))).toBe(false);
  });

  test('нет ctx/from/id → false (fail-closed)', () => {
    process.env.ADMIN_ID = '12345';
    expect(isAdmin(null)).toBe(false);
    expect(isAdmin({})).toBe(false);
    expect(isAdmin({ from: {} })).toBe(false);
    expect(isAdmin({ from: { id: null } })).toBe(false);
  });

  test('number-like id сравнивается как строка', () => {
    process.env.ADMIN_ID = '00123';
    expect(isAdmin(ctxWithId('00123'))).toBe(true);
    expect(isAdmin(ctxWithId(123))).toBe(false);
  });
});
