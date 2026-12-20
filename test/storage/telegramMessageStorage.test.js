/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb, forEachDialect } from '../helpers/testDb.js';
import {
  findTelegramMessage,
  purgeTelegramMessagesBefore,
  recordTelegramMessage,
  removeTelegramMessage,
} from '../../lib/services/storage/telegramMessageStorage.js';

forEachDialect((dialect) => {
  describe(`telegram_message on ${dialect}`, () => {
    let db;

    beforeEach(async () => {
      db = await createTestDb({ dialect });
      await db.execute(`INSERT INTO users (id, username, password) VALUES ('owner', 'owner', 'x')`);
      await db.execute(`INSERT INTO jobs (id, user_id) VALUES ('job-1', 'owner')`);
      await db.execute(
        `INSERT INTO listings (id, hash, job_id, provider, currency) VALUES ('l1', 'h1', 'job-1', 'immoscout', 'EUR')`,
      );
      await db.execute(
        `INSERT INTO configured_adapter (id, user_id, adapter_id, name, created_at, updated_at)
         VALUES ('c1', 'owner', 'telegram', 'tg', 1, 1)`,
      );
    });

    it('finds the listing a message is about, with the owner of its job', async () => {
      await recordTelegramMessage({ chatId: -100123, messageId: 42, listingId: 'l1', channelId: 'c1', sentAt: 1000 });
      expect(await findTelegramMessage(-100123, 42)).toEqual({
        chatId: '-100123',
        messageId: 42,
        listingId: 'l1',
        channelId: 'c1',
        sentAt: 1000,
        ownerId: 'owner',
      });
      expect(await findTelegramMessage(-100123, 43)).toBeNull();
      expect(await findTelegramMessage(-999, 42)).toBeNull();
    });

    it('keeps the first row when the same message is recorded twice', async () => {
      await recordTelegramMessage({ chatId: 1, messageId: 1, listingId: 'l1', channelId: 'c1', sentAt: 1 });
      await recordTelegramMessage({ chatId: 1, messageId: 1, listingId: 'l1', channelId: 'c1', sentAt: 2 });
      expect((await findTelegramMessage(1, 1)).sentAt).toBe(1);
    });

    it('forgets a message on request, and with its listing or channel', async () => {
      await recordTelegramMessage({ chatId: 1, messageId: 1, listingId: 'l1', channelId: 'c1' });
      await recordTelegramMessage({ chatId: 1, messageId: 2, listingId: 'l1', channelId: 'c1' });
      await removeTelegramMessage(1, 1);
      expect(await findTelegramMessage(1, 1)).toBeNull();
      expect(await findTelegramMessage(1, 2)).not.toBeNull();

      await db.execute(`DELETE FROM listings WHERE id = 'l1'`);
      expect(await findTelegramMessage(1, 2)).toBeNull();
    });

    it('purges messages sent before a point in time', async () => {
      await recordTelegramMessage({ chatId: 1, messageId: 1, listingId: 'l1', channelId: 'c1', sentAt: 100 });
      await recordTelegramMessage({ chatId: 1, messageId: 2, listingId: 'l1', channelId: 'c1', sentAt: 300 });
      expect(await purgeTelegramMessagesBefore(200)).toBe(1);
      expect(await findTelegramMessage(1, 1)).toBeNull();
      expect(await findTelegramMessage(1, 2)).not.toBeNull();
    });
  });
});
