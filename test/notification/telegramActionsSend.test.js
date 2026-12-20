/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// What the Telegram adapter sends when a channel has Telegram actions switched on, and that it
// sends exactly what it always did when it has not.

vi.mock('node-fetch', () => ({ default: vi.fn() }));
vi.mock('p-throttle', () => ({ default: () => (fn) => fn }));
vi.mock('../../lib/services/storage/jobStorage.js', () => ({
  getJob: (jobKey) => ({ id: jobKey, name: jobKey }),
}));
vi.mock('../../lib/services/markdown.js', () => ({ readAdapterReadme: () => '' }));
vi.mock('../../lib/services/storage/telegramMessageStorage.js', () => ({ recordTelegramMessage: vi.fn() }));

const ok = (result = { message_id: 1 }) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify({ ok: true, result }),
});

let fetchMock;
let recordTelegramMessage;
let send;
let sendPriceChange;

beforeEach(async () => {
  vi.resetModules();
  fetchMock = (await import('node-fetch')).default;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', vi.fn());
  ({ recordTelegramMessage } = await import('../../lib/services/storage/telegramMessageStorage.js'));
  recordTelegramMessage.mockReset();
  ({ send, sendPriceChange } = await import('../../lib/notification/adapter/telegram.js'));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const listing = { id: 'l1', title: 'Flat', link: 'https://example.com/a', address: 'A', price: '1€', size: '1m²' };

const channel = (fields) => ({
  id: 'telegram',
  configuredAdapterId: 'c1',
  fields: { token: 'TKN', chatId: '-100', ...fields },
});

/** Answers getChat with the given chat and every send with a message id. */
function telegram(chat = { id: -100, type: 'channel', title: 'Private' }) {
  let next = 40;
  fetchMock.mockImplementation(async (url) => (url.endsWith('/getChat') ? ok(chat) : ok({ message_id: next++ })));
}

const sentBodies = () =>
  fetchMock.mock.calls.filter(([url]) => !url.endsWith('/getChat')).map(([, opts]) => JSON.parse(opts.body));

describe('Telegram actions off', () => {
  it('sends no keyboard, asks nothing about the chat and records nothing', async () => {
    telegram();
    await send({ serviceName: 's', newListings: [listing], notificationConfig: [channel({})], jobKey: 'j' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.telegram.org/botTKN/sendMessage');
    expect(sentBodies()[0]).not.toHaveProperty('reply_markup');
    expect(recordTelegramMessage).not.toHaveBeenCalled();
  });
});

describe('Telegram actions on', () => {
  it('adds the delete button and remembers which listing the message is about', async () => {
    telegram();
    await send({
      serviceName: 's',
      newListings: [listing, { ...listing, id: 'l2' }],
      notificationConfig: [channel({ actionDeleteButton: true })],
      jobKey: 'j',
    });
    const bodies = sentBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies[0].reply_markup.inline_keyboard[0][0].callback_data).toBe('fa:del');
    expect(recordTelegramMessage.mock.calls.map(([a]) => a)).toEqual([
      { chatId: '-100', messageId: 40, listingId: 'l1', channelId: 'c1' },
      { chatId: '-100', messageId: 41, listingId: 'l2', channelId: 'c1' },
    ]);
  });

  it('records the message for notes without adding a keyboard', async () => {
    telegram();
    await send({
      serviceName: 's',
      newListings: [listing],
      notificationConfig: [channel({ actionNotesFromReplies: true })],
      jobKey: 'j',
    });
    expect(sentBodies()[0]).not.toHaveProperty('reply_markup');
    expect(recordTelegramMessage).toHaveBeenCalledTimes(1);
  });

  it('puts the keyboard on a photo as well', async () => {
    telegram();
    await send({
      serviceName: 's',
      newListings: [{ ...listing, image: 'https://example.com/x.jpg' }],
      notificationConfig: [channel({ actionDeleteButton: true })],
      jobKey: 'j',
    });
    expect(sentBodies()[0].photo).toBe('https://example.com/x.jpg');
    expect(sentBodies()[0].reply_markup).toBeDefined();
  });

  it('applies to price change messages', async () => {
    telegram();
    await sendPriceChange({
      serviceName: 's',
      priceChanges: [
        { ...listing, changeHeadline: 'Price drop', oldPrice: '2€', newPrice: '1€', changePercent: '-50%' },
      ],
      notificationConfig: [channel({ actionDeleteButton: true })],
      jobKey: 'j',
    });
    expect(sentBodies()[0].reply_markup).toBeDefined();
    expect(recordTelegramMessage).toHaveBeenCalledWith(expect.objectContaining({ listingId: 'l1' }));
  });

  it('offers nothing in a public channel', async () => {
    telegram({ id: -100, type: 'channel', title: 'Public', username: 'flats' });
    await send({
      serviceName: 's',
      newListings: [listing],
      notificationConfig: [channel({ actionDeleteButton: true, actionNotesFromReplies: true })],
      jobKey: 'j',
    });
    expect(sentBodies()[0]).not.toHaveProperty('reply_markup');
    expect(recordTelegramMessage).not.toHaveBeenCalled();
  });

  it('still counts the message as sent when remembering it fails', async () => {
    telegram();
    recordTelegramMessage.mockRejectedValue(new Error('db down'));
    await expect(
      send({
        serviceName: 's',
        newListings: [listing],
        notificationConfig: [channel({ actionDeleteButton: true })],
        jobKey: 'j',
      }),
    ).resolves.toHaveLength(1);
    expect(sentBodies()).toHaveLength(1);
  });
});
