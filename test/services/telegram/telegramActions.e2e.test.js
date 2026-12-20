/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/*
 * Telegram actions end to end: the real adapter sends listings to a fake Bot API over HTTP (through
 * the channel's `apiUrl`), the real poller long-polls it, and the taps and replies the fake hands
 * out change the listings in a real database. Only Telegram itself is simulated.
 */

vi.mock('../../../lib/services/markdown.js', () => ({ readAdapterReadme: () => '' }));
// The soft delete evicts the listing from the in-memory duplicate cache, which nothing loaded here.
vi.mock('../../../lib/services/similarity-check/similarityCache.js', () => ({
  addEntry: vi.fn(),
  readmitDuplicates: vi.fn(),
  removeEntry: vi.fn(),
}));

const { createTestDb, forEachDialect } = await import('../../helpers/testDb.js');
const { startFakeTelegramApi } = await import('../../helpers/fakeTelegramApi.js');
const { saveChannel } = await import('../../../lib/services/channels/channelService.js');
const { upsertJob, getJob } = await import('../../../lib/services/storage/jobStorage.js');
const { send } = await import('../../../lib/notification/adapter/telegram.js');
const { syncTelegramPollers, stopTelegramActions } = await import('../../../lib/services/telegram/updatePoller.js');
const { CALLBACK } = await import('../../../lib/services/telegram/telegramActions.js');

const PRIVATE_CHANNEL = { id: -1001, type: 'channel', title: 'Flats' };
const PUBLIC_CHANNEL = { id: -1002, type: 'channel', title: 'Public', username: 'flats_public' };
const GROUP = { id: -2001, type: 'supergroup', title: 'Us' };
const ANNA = { id: 555, is_bot: false, first_name: 'Anna' };
const MAX = { id: 777, is_bot: false, first_name: 'Max' };

let tokenSeq = 0;

forEachDialect((dialect) => {
  describe(`Telegram actions end to end on ${dialect}`, () => {
    let db;
    let telegram;
    let token;

    beforeEach(async () => {
      db = await createTestDb({ dialect });
      telegram = await startFakeTelegramApi({
        chats: {
          [PRIVATE_CHANNEL.id]: PRIVATE_CHANNEL,
          [PUBLIC_CHANNEL.id]: PUBLIC_CHANNEL,
          [GROUP.id]: GROUP,
        },
        memberStatus: (chatId, userId) => (userId === ANNA.id ? 'administrator' : 'member'),
      });
      // A token per test, so the adapter's per-bot caches never carry over.
      token = `TEST${++tokenSeq}`;
      await db.execute(`INSERT INTO users (id, username, password, is_admin) VALUES ('owner', 'owner', 'x', 0)`);
    });

    afterEach(async () => {
      await stopTelegramActions();
      await telegram.close();
    });

    /** A channel, a job using it, and listings in that job. Returns the job's channel entries. */
    async function setup(chat, fields, listingIds = ['l1']) {
      // Saved the way the channel form saves it, so the new fields pass the same validation.
      const saved = await saveChannel(
        { id: 'owner', isAdmin: false },
        {
          adapterId: 'telegram',
          name: 'tg',
          fields: { token, chatId: String(chat.id), apiUrl: telegram.url, ...fields },
        },
      );
      expect(saved.ok).toBe(true);
      const channelId = saved.channel.id;
      await upsertJob({
        jobId: 'job-1',
        userId: 'owner',
        name: 'Köln',
        provider: [],
        notificationAdapter: [{ configuredAdapterId: channelId }],
        shareWithUsers: [],
      });
      for (const id of listingIds) {
        await db.execute(
          `INSERT INTO listings (id, hash, job_id, provider, title, link, currency, is_active)
           VALUES (?, ?, 'job-1', 'immoscout', ?, ?, 'EUR', 1)`,
          [id, `hash-${id}`, `Flat ${id}`, `https://example.com/${id}`],
        );
      }
      const job = await getJob('job-1');
      return job.notificationAdapter;
    }

    async function notify(notificationConfig, ids = ['l1']) {
      await send({
        serviceName: 'immoscout',
        newListings: ids.map((id) => ({ id, title: `Flat ${id}`, link: `https://example.com/${id}`, price: '1 €' })),
        notificationConfig,
        jobKey: 'job-1',
      });
    }

    const sends = () => telegram.calls.filter((c) => c.method === 'sendMessage');
    const listingRow = (id) => db.get(`SELECT manually_deleted, notes FROM listings WHERE id = ?`, [id]);

    const tap = (chat, messageId, data, from = ANNA) =>
      telegram.push({
        callback_query: {
          id: `q${messageId}${data}`,
          from,
          chat_instance: '1',
          data,
          message: { message_id: messageId, date: Math.floor(Date.now() / 1000), chat },
        },
      });

    it('changes nothing for a channel without actions', async () => {
      const config = await setup(PRIVATE_CHANNEL, {});
      await notify(config);
      expect(await syncTelegramPollers()).toBe(0);
      expect(telegram.calls.map((c) => c.method)).toEqual(['sendMessage']);
      expect(sends()[0].body).not.toHaveProperty('reply_markup');
      expect(Number((await db.get('SELECT COUNT(*) AS n FROM telegram_message')).n)).toBe(0);
    });

    it('deletes a listing from a private channel after a confirmation', async () => {
      const config = await setup(PRIVATE_CHANNEL, { actionDeleteButton: true });
      await notify(config);
      const sent = sends()[0].body;
      expect(sent.reply_markup.inline_keyboard[0][0].callback_data).toBe(CALLBACK.DELETE);
      expect(await syncTelegramPollers()).toBe(1);

      tap(PRIVATE_CHANNEL, 100, CALLBACK.DELETE);
      const confirm = await telegram.waitFor('editMessageReplyMarkup');
      expect(confirm.reply_markup.inline_keyboard[0].map((b) => b.callback_data)).toEqual([
        CALLBACK.DELETE_CONFIRM,
        CALLBACK.DELETE_CANCEL,
      ]);
      expect(Number((await listingRow('l1')).manually_deleted)).toBe(0);

      tap(PRIVATE_CHANNEL, 100, CALLBACK.DELETE_CONFIRM);
      expect(await telegram.waitFor('deleteMessage')).toEqual({ chat_id: PRIVATE_CHANNEL.id, message_id: 100 });
      await telegram.waitFor('answerCallbackQuery', (b) => b.text === 'Deleted in Fredy');
      expect(Number((await listingRow('l1')).manually_deleted)).toBe(1);
    });

    it('marks a message it may no longer delete', async () => {
      await telegram.close();
      telegram = await startFakeTelegramApi({
        chats: { [PRIVATE_CHANNEL.id]: PRIVATE_CHANNEL },
        canDelete: () => false,
      });
      const config = await setup(PRIVATE_CHANNEL, { actionDeleteButton: true });
      await notify(config);
      await syncTelegramPollers();

      tap(PRIVATE_CHANNEL, 100, CALLBACK.DELETE_CONFIRM);
      const marked = await telegram.waitFor('editMessageReplyMarkup');
      expect(marked.reply_markup.inline_keyboard[0][0].text).toBe('🗑 Deleted in Fredy');
      expect(Number((await listingRow('l1')).manually_deleted)).toBe(1);
    });

    it('saves a channel reply as a note, signed when posts are signed', async () => {
      const config = await setup(PRIVATE_CHANNEL, { actionNotesFromReplies: true }, ['l1', 'l2']);
      await notify(config, ['l1', 'l2']);
      expect(sends().every((c) => c.body.reply_markup == null)).toBe(true);
      await syncTelegramPollers();

      telegram.push({
        channel_post: {
          message_id: 200,
          date: Math.floor(Date.now() / 1000),
          chat: PRIVATE_CHANNEL,
          sender_chat: PRIVATE_CHANNEL,
          author_signature: 'Anna',
          text: 'Viewing on Monday 18:00',
          reply_to_message: { message_id: 101, chat: PRIVATE_CHANNEL },
        },
      });
      await telegram.waitFor('setMessageReaction', (b) => b.message_id === 200);
      expect((await listingRow('l2')).notes).toMatch(/· Anna\] Viewing on Monday 18:00$/);
      expect((await listingRow('l1')).notes ?? null).toBeNull();
    });

    it('takes buttons and notes in a group from admins only', async () => {
      const config = await setup(GROUP, { actionDeleteButton: true, actionNotesFromReplies: true });
      await notify(config);
      await syncTelegramPollers();

      tap(GROUP, 100, CALLBACK.DELETE_CONFIRM, MAX);
      await telegram.waitFor('answerCallbackQuery', (b) => b.show_alert === true);
      telegram.push({
        message: {
          message_id: 201,
          date: Math.floor(Date.now() / 1000),
          chat: GROUP,
          from: MAX,
          text: 'not mine to say',
          reply_to_message: { message_id: 100, chat: GROUP },
        },
      });
      telegram.push({
        message: {
          message_id: 202,
          date: Math.floor(Date.now() / 1000),
          chat: GROUP,
          from: ANNA,
          text: 'call the agent',
          reply_to_message: { message_id: 100, chat: GROUP },
        },
      });
      await telegram.waitFor('setMessageReaction', (b) => b.message_id === 202);
      const row = await listingRow('l1');
      expect(Number(row.manually_deleted)).toBe(0);
      expect(row.notes).toMatch(/· Anna\] call the agent$/);
      expect(row.notes).not.toContain('not mine');
    });

    it('offers nothing in a public channel', async () => {
      const config = await setup(PUBLIC_CHANNEL, { actionDeleteButton: true, actionNotesFromReplies: true });
      await notify(config);
      expect(sends()[0].body).not.toHaveProperty('reply_markup');
      await syncTelegramPollers();

      tap(PUBLIC_CHANNEL, 100, CALLBACK.DELETE_CONFIRM);
      await telegram.waitFor('answerCallbackQuery');
      expect(Number((await listingRow('l1')).manually_deleted)).toBe(0);
      expect(telegram.calls.map((c) => c.method)).not.toContain('deleteMessage');
    });
  });
});
