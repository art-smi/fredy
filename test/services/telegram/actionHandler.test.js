/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createActionHandler } from '../../../lib/services/telegram/actionHandler.js';
import { CALLBACK } from '../../../lib/services/telegram/telegramActions.js';

const OWNER = { id: 'owner', isAdmin: false };
const PRIVATE_CHANNEL = { id: -1001, type: 'channel', title: 'Flats' };
const PUBLIC_CHANNEL = { id: -1002, type: 'channel', title: 'Flats', username: 'flats' };
const GROUP = { id: -2001, type: 'supergroup', title: 'Us' };
const DM = { id: 555, type: 'private' };
const ANNA = { id: 555, is_bot: false, first_name: 'Anna' };
const STRANGER = { id: 777, is_bot: false, first_name: 'Max' };

let api;
let calls;
let deps;
let fields;
let notes;
let memberStatus;

const record = (chat, messageId = 10) => ({
  chatId: String(chat.id),
  messageId,
  listingId: 'l1',
  channelId: 'c1',
  sentAt: 0,
  ownerId: 'owner',
});

function handler() {
  return createActionHandler({ api, channels: () => new Map([['c1', { id: 'c1', fields }]]), deps });
}

const methods = () => calls.map(([method]) => method);
const callOf = (method) => calls.find(([m]) => m === method)?.[1];

beforeEach(() => {
  calls = [];
  memberStatus = 'administrator';
  notes = null;
  fields = { actionDeleteButton: true, actionNotesFromReplies: true };
  api = vi.fn(async (method, body) => {
    calls.push([method, body]);
    if (method === 'getChatMember') return { status: memberStatus };
    return true;
  });
  deps = {
    findTelegramMessage: vi.fn(async (chatId, messageId) =>
      messageId === 10 ? record({ id: chatId }, messageId) : null,
    ),
    removeTelegramMessage: vi.fn(async () => {}),
    getUser: vi.fn(async (id) => (id === 'owner' ? OWNER : null)),
    getListingById: vi.fn(async () => ({ id: 'l1', notes })),
    deleteListingsFor: vi.fn(async () => ({ ok: true, deleted: 1 })),
    setListingNotesFor: vi.fn(async (user, id, value) => ({ ok: true, notes: value })),
  };
});

const tap = (chat, data, from = ANNA, messageId = 10) => ({
  update_id: 1,
  callback_query: { id: 'q1', from, data, message: { message_id: messageId, date: 1, chat } },
});

const reply = (chat, text, extra = {}) => ({
  update_id: 2,
  [chat.type === 'channel' ? 'channel_post' : 'message']: {
    message_id: 11,
    date: 1766239380,
    chat,
    text,
    reply_to_message: { message_id: 10, chat },
    ...extra,
  },
});

describe('delete button', () => {
  it('asks for confirmation first', async () => {
    await handler().handleUpdate(tap(PRIVATE_CHANNEL, CALLBACK.DELETE));
    expect(callOf('editMessageReplyMarkup').reply_markup.inline_keyboard[0].map((b) => b.callback_data)).toEqual([
      CALLBACK.DELETE_CONFIRM,
      CALLBACK.DELETE_CANCEL,
    ]);
    expect(deps.deleteListingsFor).not.toHaveBeenCalled();
    expect(methods()).toContain('answerCallbackQuery');
  });

  it('puts the delete button back on cancel', async () => {
    await handler().handleUpdate(tap(PRIVATE_CHANNEL, CALLBACK.DELETE_CANCEL));
    expect(callOf('editMessageReplyMarkup').reply_markup.inline_keyboard[0][0].callback_data).toBe(CALLBACK.DELETE);
    expect(deps.deleteListingsFor).not.toHaveBeenCalled();
  });

  it('deletes the listing as its owner and removes the message', async () => {
    await handler().handleUpdate(tap(PRIVATE_CHANNEL, CALLBACK.DELETE_CONFIRM));
    expect(deps.deleteListingsFor).toHaveBeenCalledWith(OWNER, ['l1']);
    expect(callOf('deleteMessage')).toEqual({ chat_id: PRIVATE_CHANNEL.id, message_id: 10 });
    expect(deps.removeTelegramMessage).toHaveBeenCalledWith(PRIVATE_CHANNEL.id, 10);
    expect(callOf('answerCallbackQuery').text).toBe('Deleted in Fredy');
  });

  it('marks the message instead when Telegram no longer lets the bot delete it', async () => {
    api.mockImplementation(async (method, body) => {
      calls.push([method, body]);
      if (method === 'getChatMember') return { status: 'administrator' };
      if (method === 'deleteMessage') throw new Error("message can't be deleted");
      return true;
    });
    await handler().handleUpdate(tap(PRIVATE_CHANNEL, CALLBACK.DELETE_CONFIRM));
    expect(callOf('editMessageReplyMarkup').reply_markup.inline_keyboard[0][0].callback_data).toBe(CALLBACK.NOOP);
    expect(deps.removeTelegramMessage).not.toHaveBeenCalled();
  });

  it('refuses members who are not admins', async () => {
    memberStatus = 'member';
    await handler().handleUpdate(tap(GROUP, CALLBACK.DELETE_CONFIRM, STRANGER));
    expect(deps.deleteListingsFor).not.toHaveBeenCalled();
    expect(callOf('answerCallbackQuery')).toMatchObject({ show_alert: true });
  });

  it('refuses admins missing from the allow-list', async () => {
    fields.actionAllowedUserIds = '555';
    await handler().handleUpdate(tap(GROUP, CALLBACK.DELETE_CONFIRM, STRANGER));
    expect(deps.deleteListingsFor).not.toHaveBeenCalled();
    expect(methods()).not.toContain('getChatMember');
  });

  it('asks Telegram once about the same admin', async () => {
    const h = handler();
    await h.handleUpdate(tap(GROUP, CALLBACK.DELETE));
    await h.handleUpdate(tap(GROUP, CALLBACK.DELETE_CANCEL));
    expect(methods().filter((m) => m === 'getChatMember')).toHaveLength(1);
  });

  it('lets the one person of a direct chat act without asking Telegram', async () => {
    await handler().handleUpdate(tap(DM, CALLBACK.DELETE_CONFIRM));
    expect(deps.deleteListingsFor).toHaveBeenCalled();
    expect(methods()).not.toContain('getChatMember');
  });

  it('does nothing when the channel has the button switched off', async () => {
    fields = { actionNotesFromReplies: true };
    await handler().handleUpdate(tap(PRIVATE_CHANNEL, CALLBACK.DELETE_CONFIRM));
    expect(deps.deleteListingsFor).not.toHaveBeenCalled();
  });

  it('answers a tap on a message it does not know', async () => {
    await handler().handleUpdate(tap(PRIVATE_CHANNEL, CALLBACK.DELETE_CONFIRM, ANNA, 99));
    expect(deps.deleteListingsFor).not.toHaveBeenCalled();
    expect(methods()).toEqual(['answerCallbackQuery']);
  });

  it('ignores public channels', async () => {
    await handler().handleUpdate(tap(PUBLIC_CHANNEL, CALLBACK.DELETE_CONFIRM));
    expect(deps.findTelegramMessage).not.toHaveBeenCalled();
    expect(deps.deleteListingsFor).not.toHaveBeenCalled();
  });

  it('ignores buttons that are not Fredy’s', async () => {
    await handler().handleUpdate(tap(PRIVATE_CHANNEL, 'other:thing'));
    expect(calls).toEqual([]);
  });
});

describe('notes from replies', () => {
  it('appends a channel reply, signed with the channel when posts are unsigned', async () => {
    notes = 'earlier';
    await handler().handleUpdate(reply(PRIVATE_CHANNEL, 'Call on Monday', { sender_chat: PRIVATE_CHANNEL }));
    const [, id, value] = deps.setListingNotesFor.mock.calls[0];
    expect(id).toBe('l1');
    expect(value).toMatch(/^earlier\n\[\d{2} \w{3} \d{2}:\d{2} · Flats\] Call on Monday$/);
    expect(callOf('setMessageReaction')).toMatchObject({ message_id: 11 });
  });

  it('uses the signature of a signed channel post', async () => {
    await handler().handleUpdate(
      reply(PRIVATE_CHANNEL, 'nice', { sender_chat: PRIVATE_CHANNEL, author_signature: 'Anna' }),
    );
    expect(deps.setListingNotesFor.mock.calls[0][2]).toContain('· Anna] nice');
  });

  it('takes a group reply from an admin only', async () => {
    memberStatus = 'member';
    await handler().handleUpdate(reply(GROUP, 'hi', { from: STRANGER }));
    expect(deps.setListingNotesFor).not.toHaveBeenCalled();

    memberStatus = 'administrator';
    await handler().handleUpdate(reply(GROUP, 'hi', { from: ANNA }));
    expect(deps.setListingNotesFor).toHaveBeenCalled();
  });

  it('removes the reply and marks the listing message when asked to', async () => {
    fields.actionCleanupReplies = true;
    await handler().handleUpdate(reply(DM, 'ok', { from: ANNA }));
    expect(callOf('deleteMessage')).toEqual({ chat_id: DM.id, message_id: 11 });
    expect(callOf('setMessageReaction')).toMatchObject({ message_id: 10, reaction: [{ type: 'emoji', emoji: '✍' }] });
  });

  it('ignores commands, replies to other messages and notes switched off', async () => {
    await handler().handleUpdate(reply(DM, '/start', { from: ANNA }));
    await handler().handleUpdate({
      update_id: 3,
      message: { message_id: 12, date: 1, chat: DM, from: ANNA, text: 'x', reply_to_message: { message_id: 99 } },
    });
    fields = { actionDeleteButton: true };
    await handler().handleUpdate(reply(DM, 'x', { from: ANNA }));
    expect(deps.setListingNotesFor).not.toHaveBeenCalled();
  });

  it('ignores public channels', async () => {
    await handler().handleUpdate(reply(PUBLIC_CHANNEL, 'x', { sender_chat: PUBLIC_CHANNEL }));
    expect(deps.setListingNotesFor).not.toHaveBeenCalled();
  });

  it('does not save a note past the notes limit', async () => {
    notes = 'x'.repeat(20000);
    await handler().handleUpdate(reply(DM, 'more', { from: ANNA }));
    expect(deps.setListingNotesFor).not.toHaveBeenCalled();
    expect(callOf('setMessageReaction').reaction[0].emoji).toBe('👎');
  });
});
