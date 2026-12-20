/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect } from 'vitest';
import {
  CALLBACK,
  actionsOf,
  appendNote,
  authorOf,
  isPublicChannel,
  listingKeyboard,
  noteLine,
} from '../../../lib/services/telegram/telegramActions.js';

describe('actionsOf', () => {
  it('has everything off for a channel that never heard of actions', () => {
    expect(actionsOf({ token: 't', chatId: '1' })).toEqual({
      deleteButton: false,
      notes: false,
      cleanupReplies: false,
      allowedUserIds: [],
      any: false,
    });
    expect(actionsOf(undefined).any).toBe(false);
  });

  it('reads the switches, also when stored as strings', () => {
    const a = actionsOf({ actionDeleteButton: true, actionNotesFromReplies: 'true', actionCleanupReplies: true });
    expect(a).toMatchObject({ deleteButton: true, notes: true, cleanupReplies: true, any: true });
  });

  it('only cleans up replies when notes are on', () => {
    expect(actionsOf({ actionDeleteButton: true, actionCleanupReplies: true }).cleanupReplies).toBe(false);
  });

  it('keeps only numeric user ids', () => {
    expect(actionsOf({ actionAllowedUserIds: ' 123, abc,456 ,, -7' }).allowedUserIds).toEqual(['123', '456']);
  });
});

describe('listingKeyboard', () => {
  it('is a single delete button, and nothing without one', () => {
    expect(listingKeyboard(actionsOf({ actionDeleteButton: true }))).toEqual({
      inline_keyboard: [[{ text: '🗑 Delete', callback_data: CALLBACK.DELETE }]],
    });
    expect(listingKeyboard(actionsOf({ actionNotesFromReplies: true }))).toBeNull();
  });

  it('keeps every callback within Telegram’s 64 bytes', () => {
    for (const data of Object.values(CALLBACK)) expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
  });
});

describe('isPublicChannel', () => {
  it('is a channel with a username', () => {
    expect(isPublicChannel({ type: 'channel', username: 'flats' })).toBe(true);
    expect(isPublicChannel({ type: 'channel' })).toBe(false);
    expect(isPublicChannel({ type: 'supergroup', username: 'flats' })).toBe(false);
    expect(isPublicChannel(null)).toBe(false);
  });
});

describe('authorOf', () => {
  it('names a person by their name', () => {
    expect(authorOf({ from: { id: 1, first_name: 'Anna', last_name: 'K' } })).toBe('Anna K');
    expect(authorOf({ from: { id: 1, username: 'anna' } })).toBe('@anna');
  });

  it('uses the signature of a channel post, else the channel title', () => {
    const chat = { id: -1, title: 'Flats' };
    expect(authorOf({ chat, sender_chat: chat, author_signature: 'Anna' })).toBe('Anna');
    expect(authorOf({ chat, sender_chat: chat })).toBe('Flats');
  });
});

describe('notes', () => {
  it('stamps a line with date, time and author', () => {
    // 2026-12-20 14:03 UTC
    expect(noteLine('  call them  ', 'Anna', Date.UTC(2026, 11, 20, 14, 3) / 1000, 'UTC')).toBe(
      '[20 Dec 14:03 · Anna] call them',
    );
  });

  it('appends on its own line', () => {
    expect(appendNote(null, 'b')).toBe('b');
    expect(appendNote('a\n', 'b')).toBe('a\nb');
  });
});
