/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * The pure half of Telegram actions: which actions a channel has switched on, the buttons that go
 * under a listing message, and how a button press is named. Nothing here talks to Telegram or the
 * database, so the adapter, the poller and the tests can all share it.
 *
 * Every action is off by default. A channel that switches none of them on sends exactly the
 * messages it sent before the feature existed, and no poller runs for its bot.
 */

/** Prefix of every callback_data Fredy puts on a button, so foreign buttons are ignored. */
export const CALLBACK_PREFIX = 'fa:';

/** @enum {string} */
export const CALLBACK = Object.freeze({
  DELETE: `${CALLBACK_PREFIX}del`,
  DELETE_CONFIRM: `${CALLBACK_PREFIX}delok`,
  DELETE_CANCEL: `${CALLBACK_PREFIX}delno`,
  NOOP: `${CALLBACK_PREFIX}noop`,
});

/**
 * @typedef {Object} TelegramActions
 * @property {boolean} deleteButton - A 🗑 button under each listing, confirmed before it deletes.
 * @property {boolean} notes - A reply to a listing message is appended to the listing's notes.
 * @property {boolean} cleanupReplies - The reply is deleted once it has been saved as a note.
 * @property {string[]} allowedUserIds - When not empty, only these Telegram user ids may act.
 * @property {boolean} any - Whether anything is switched on at all.
 */

/**
 * @param {unknown} value - A boolean field as stored; older or hand-written configs may hold a string.
 * @returns {boolean}
 */
const isOn = (value) => value === true || value === 'true';

/**
 * Read the action settings out of a Telegram channel's fields.
 *
 * @param {Record<string, any>|null|undefined} fields
 * @returns {TelegramActions}
 */
export function actionsOf(fields) {
  const deleteButton = isOn(fields?.actionDeleteButton);
  const notes = isOn(fields?.actionNotesFromReplies);
  const allowedUserIds = String(fields?.actionAllowedUserIds ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s));
  return {
    deleteButton,
    notes,
    cleanupReplies: notes && isOn(fields?.actionCleanupReplies),
    allowedUserIds,
    any: deleteButton || notes,
  };
}

/**
 * The keyboard under a fresh listing message, or null when it carries none.
 *
 * @param {TelegramActions} actions
 * @returns {{inline_keyboard: Array<Array<{text: string, callback_data: string}>>}|null}
 */
export function listingKeyboard(actions) {
  if (!actions.deleteButton) return null;
  return { inline_keyboard: [[{ text: '🗑 Delete', callback_data: CALLBACK.DELETE }]] };
}

/**
 * The keyboard asking whether the delete was meant.
 *
 * @returns {{inline_keyboard: Array<Array<{text: string, callback_data: string}>>}}
 */
export function confirmDeleteKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '🗑 Yes, delete', callback_data: CALLBACK.DELETE_CONFIRM },
        { text: 'Cancel', callback_data: CALLBACK.DELETE_CANCEL },
      ],
    ],
  };
}

/**
 * The keyboard left on a message that could not be removed, saying what happened to its listing.
 *
 * @returns {{inline_keyboard: Array<Array<{text: string, callback_data: string}>>}}
 */
export function deletedKeyboard() {
  return { inline_keyboard: [[{ text: '🗑 Deleted in Fredy', callback_data: CALLBACK.NOOP }]] };
}

/**
 * Whether a chat is a public channel, where actions are not offered: every subscriber would see the
 * buttons, and nobody but the admins could use them.
 *
 * @param {{type?: string, username?: string}|null|undefined} chat
 * @returns {boolean}
 */
export function isPublicChannel(chat) {
  return chat?.type === 'channel' && typeof chat.username === 'string' && chat.username.length > 0;
}

/**
 * The name a note is signed with.
 *
 * In a channel the post comes from the channel itself; only "Sign messages" adds the author's name.
 *
 * @param {Object} message - A Telegram Message.
 * @returns {string}
 */
export function authorOf(message) {
  const from = message?.from;
  if (from != null && message?.sender_chat == null) {
    const name = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
    return name || (from.username ? `@${from.username}` : String(from.id));
  }
  if (typeof message?.author_signature === 'string' && message.author_signature.trim() !== '') {
    return message.author_signature.trim();
  }
  return message?.sender_chat?.title || message?.chat?.title || 'Telegram';
}

/**
 * The line appended to a listing's notes for one Telegram reply.
 *
 * @param {string} text
 * @param {string} author
 * @param {number} dateSeconds - Telegram's `message.date`.
 * @param {string} [timeZone] - Defaults to the server's.
 * @returns {string}
 */
export function noteLine(text, author, dateSeconds, timeZone) {
  const when = new Date((dateSeconds || Math.floor(Date.now() / 1000)) * 1000);
  const stamp = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(timeZone ? { timeZone } : {}),
  })
    .format(when)
    .replace(',', '');
  return `[${stamp} · ${author}] ${text.trim()}`;
}

/**
 * Append a line to existing notes, on its own line, the way the MCP `add_listing_note` tool does.
 *
 * @param {string|null|undefined} existing
 * @param {string} line
 * @returns {string}
 */
export function appendNote(existing, line) {
  const before = typeof existing === 'string' ? existing.trim() : '';
  return before.length > 0 ? `${before}\n${line}` : line;
}
