/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../lib/services/storage/telegramMessageStorage.js', () => ({
  purgeTelegramMessagesBefore: vi.fn(async () => 0),
  findTelegramMessage: vi.fn(async () => null),
  removeTelegramMessage: vi.fn(),
}));

const { groupChannelsByBot, syncTelegramPollers, stopTelegramActions } =
  await import('../../../lib/services/telegram/updatePoller.js');

const tg = (id, fields, adapterId = 'telegram') => ({ id, adapterId, fields: { token: 'T1', chatId: '1', ...fields } });

/** A Bot API stand-in whose getUpdates hangs until the poller aborts it. */
function fakeApi(log) {
  return (params) =>
    async (method, body, { signal } = {}) => {
      log.push({ token: params.token, method, body });
      if (method !== 'getUpdates') return true;
      await new Promise((resolve) => signal?.addEventListener('abort', resolve, { once: true }));
      throw new Error('aborted');
    };
}

afterEach(async () => {
  await stopTelegramActions();
});

describe('groupChannelsByBot', () => {
  it('keeps only Telegram channels with an action on, one entry per bot', () => {
    const bots = groupChannelsByBot([
      tg('a', { actionDeleteButton: true }),
      tg('b', { actionNotesFromReplies: true }),
      tg('c', {}),
      tg('d', { actionDeleteButton: true, token: 'T2' }),
      tg('e', { actionDeleteButton: true }, 'slack'),
      tg('f', { actionDeleteButton: true, token: '  ' }),
    ]);
    expect([...bots.values()].map((b) => [b.token, [...b.channels.keys()]])).toEqual([
      ['T1', ['a', 'b']],
      ['T2', ['d']],
    ]);
  });

  it('tells bots on different api urls apart', () => {
    const bots = groupChannelsByBot([
      tg('a', { actionDeleteButton: true }),
      tg('b', { actionDeleteButton: true, apiUrl: 'https://relay.example.com/' }),
    ]);
    expect([...bots.values()].map((b) => b.apiUrl)).toEqual(['https://api.telegram.org', 'https://relay.example.com']);
  });
});

describe('syncTelegramPollers', () => {
  let log;
  beforeEach(() => {
    log = [];
  });

  it('polls nothing while no channel has actions on', async () => {
    expect(await syncTelegramPollers({ loadChannels: async () => [tg('a', {})], apiFactory: fakeApi(log) })).toBe(0);
    expect(log).toEqual([]);
  });

  it('starts one poller per bot and stops it once its actions are switched off', async () => {
    let channels = [tg('a', { actionDeleteButton: true }), tg('b', { actionNotesFromReplies: true })];
    const options = { loadChannels: async () => channels, apiFactory: fakeApi(log) };

    expect(await syncTelegramPollers(options)).toBe(1);
    await vi.waitFor(() => expect(log.some((c) => c.method === 'getUpdates')).toBe(true));
    expect(log.find((c) => c.method === 'getUpdates').body.allowed_updates).toEqual([
      'message',
      'channel_post',
      'callback_query',
    ]);

    // A second sync with the same settings keeps the running poller.
    expect(await syncTelegramPollers(options)).toBe(1);
    expect(log.filter((c) => c.method === 'getUpdates')).toHaveLength(1);

    channels = [tg('a', {}), tg('b', {})];
    expect(await syncTelegramPollers(options)).toBe(0);
  });

  it('never removes a webhook someone else set', async () => {
    await syncTelegramPollers({
      loadChannels: async () => [tg('a', { actionDeleteButton: true })],
      apiFactory: fakeApi(log),
    });
    await vi.waitFor(() => expect(log.length).toBeGreaterThan(0));
    expect(log.map((c) => c.method)).not.toContain('deleteWebhook');
  });
});
