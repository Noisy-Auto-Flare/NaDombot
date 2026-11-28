/**
 * P0 ops: индекс user_events.createdAt для глобального ретеншна
 * (DELETE FROM user_events WHERE createdAt < cutoff).
 */

'use strict';

process.env.SQLITE_PATH = ':memory:';

const { QueryTypes } = require('sequelize');

describe('UserEvent — индекс ретеншна', () => {
  let sequelize;

  beforeAll(async () => {
    sequelize = require('../../src/config/database').sequelize;
    require('../../src/models');
    await sequelize.sync({ force: true });
  });

  afterAll(async () => {
    await sequelize.close();
  });

  test('sequelize.sync() создаёт idx_user_events_created', async () => {
    const indexes = await sequelize.query("PRAGMA index_list('user_events')", { type: QueryTypes.SELECT });
    const idx = indexes.find((r) => r.name === 'idx_user_events_created');
    expect(idx).toBeTruthy();

    const cols = await sequelize.query("PRAGMA index_info('idx_user_events_created')", { type: QueryTypes.SELECT });
    expect(cols.map((c) => c.name)).toEqual(['createdAt']);
  });
});
