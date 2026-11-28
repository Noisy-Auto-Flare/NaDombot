/**
 * P0: безопасное логирование ошибок.
 * safeError() отдаёт только name/code/message и маскирует SQL/хост/стек;
 * logger.error/warn нормализуют любой Error-аргумент автоматически,
 * а SQL-подобные строки заменяют на 'database error'.
 */

'use strict';

process.env.LOG_LEVEL = 'debug';

const logger = require('../../src/utils/logger');

describe('logger.safeError', () => {
  test('обычная ошибка: name/code/message, без stack и исходного объекта', () => {
    const err = new Error('boom');
    err.code = 'E_TEST';
    const safe = logger.safeError(err);
    expect(safe).toEqual({ name: 'Error', code: 'E_TEST', message: 'boom' });
    expect(safe).not.toHaveProperty('stack');
    expect(safe).not.toBe(err);
  });

  test('Sequelize/DB ошибка маскируется независимо от текста', () => {
    const err = new Error('Validation error');
    err.name = 'SequelizeUniqueConstraintError';
    expect(logger.safeError(err)).toEqual({
      name: 'SequelizeUniqueConstraintError',
      code: undefined,
      message: 'database error'
    });
  });

  test('SQL в message → database error, секрет не утекает', () => {
    const err = new Error('SELECT secret FROM users WHERE token = SECRET');
    expect(logger.safeError(err).message).toBe('database error');
  });

  test('SQL в err.message (не только query) маскируется, query не попадает в результат', () => {
    const err = new Error('DELETE FROM settings WHERE value = SECRET');
    err.query = 'UPDATE users SET token = SECRET';
    const safe = logger.safeError(err);

    expect(safe).toEqual({ name: 'Error', code: undefined, message: 'database error' });
    expect(safe).not.toHaveProperty('query');
    expect(JSON.stringify(safe)).not.toContain('SECRET');
  });

  test('длинное message обрезается до 200 символов', () => {
    const safe = logger.safeError(new Error('x'.repeat(500)));
    expect(safe.message).toHaveLength(200);
  });

  test('не-Error значение не роняет логгер', () => {
    expect(logger.safeError(null)).toEqual({ name: 'Error', code: undefined, message: 'unknown' });
    expect(logger.safeError('plain').message).toBe('plain');
  });
});

describe('logger.error/warn нормализуют Error', () => {
  let errorSpy;
  let warnSpy;

  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  test('logger.error("...", err) не печатает SQL/секрет/stack', () => {
    const err = new Error('SELECT secret FROM users WHERE token = SECRET');
    logger.error('Ошибка в боте:', err);

    const output = errorSpy.mock.calls
      .map((args) => args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
      .join('\n');
    expect(output).toContain('Ошибка в боте:');
    expect(output).toContain('database error');
    expect(output).not.toContain('SELECT');
    expect(output).not.toContain('SECRET');
    expect(output).not.toContain('stack');
  });

  test('logger.warn нормализует Error-аргумент', () => {
    logger.warn('warn:', new Error('INSERT INTO settings VALUES (SECRET)'));
    const output = warnSpy.mock.calls
      .map((args) => args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
      .join('\n');
    expect(output).toContain('database error');
    expect(output).not.toContain('INSERT');
    expect(output).not.toContain('SECRET');
  });

  test('строковые аргументы без SQL остаются как есть', () => {
    logger.error('обычный текст');
    expect(errorSpy).toHaveBeenCalledWith('обычный текст');
  });

  test('logger.error маскирует SQL-подобный строковый аргумент', () => {
    logger.error('failed:', 'SELECT * FROM users WHERE token=SECRET');

    expect(errorSpy).toHaveBeenCalledWith('failed:', 'database error');
    const output = errorSpy.mock.calls.flat().join(' ');
    expect(output).toContain('failed:');
    expect(output).toContain('database error');
    expect(output).not.toContain('SELECT');
    expect(output).not.toContain('SECRET');
  });

  test('logger.warn маскирует SQLITE_/parameters в строке', () => {
    logger.warn('warn:', 'SQLITE_CONSTRAINT: parameters [SECRET]');
    expect(warnSpy).toHaveBeenCalledWith('warn:', 'database error');
    expect(warnSpy.mock.calls.flat().join(' ')).not.toContain('SECRET');
  });
});
