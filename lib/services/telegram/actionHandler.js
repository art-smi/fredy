/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import logger from '../logger.js';
import { findTelegramMessage, removeTelegramMessage } from '../storage/telegramMessageStorage.js';
import { getUser } from '../storage/userStorage.js';
import { getListingById } from '../storage/listingsStorage.js';
import { deleteListingsFor, setListingNotesFor, MAX_LISTING_NOTES_LENGTH } from '../listings/listingActionService.js';
import {
  CALLBACK,
  CALLBACK_PREFIX,
  actionsOf,
  appendNote,
  authorOf,
  confirmDeleteKeyboard,
  deletedKeyboard,
  isPublicChannel,
  listingKeyboard,
  noteLine,
} from './telegramActions.js';

/** How long a "is this user an admin of that chat" answer is trusted. */
const ADMIN_CACHE_MS = 5 * 60 * 1000;
const ADMIN_STATUSES = new Set(['creator', 'administrator']);

/**
 * @typedef {Object} HandlerDeps
 * @property {typeof findTelegramMessage} findTelegramMessage
 * @property {typeof removeTelegramMessage} removeTelegramMessage
 * @property {typeof getUser} getUser
 * @property {typeof getListingById} getListingById
 * @property {typeof deleteListingsFor} deleteListingsFor
 * @property {typeof setListingNotesFor} setListingNotesFor
 * @property {() => number} now
 */

/** @type {HandlerDeps} */
const defaultDeps = {
  findTelegramMessage,
  removeTelegramMessage,
  getUser,
  getListingById,
  deleteListingsFor,
  setListingNotesFor,
  now: () => Date.now(),
};

/**
 * Build the handler for the updates of one bot.
 *
 * One bot token may serve several Fredy channels (two jobs posting to two chats with the same bot).
 * A message is tied to the channel that sent it, and that channel's settings decide which actions
 * apply, so a chat where actions are off stays untouched even if the same bot has them on elsewhere.
 *
 * Who may act: in a direct chat with the bot, its one human; in a group or a channel, its creator
 * and administrators. A channel's `actionAllowedUserIds` narrows that further. Public channels are
 * never served.
 *
 * @param {Object} params
 * @param {(method: string, body?: object) => Promise<any>} params.api - See `createTelegramApi`.
 * @param {() => Map<string, {id: string, fields: Record<string, any>}>} params.channels - The
 *   Telegram channels using this bot, by id. A function, so the poller can refresh them.
 * @param {Partial<HandlerDeps>} [params.deps]
 * @returns {{handleUpdate: (update: Object) => Promise<void>}}
 */
export function createActionHandler({ api, channels, deps = {} }) {
  const d = { ...defaultDeps, ...deps };
  /** @type {Map<string, {admin: boolean, at: number}>} */
  const adminCache = new Map();
  const warnedPublic = new Set();

  /**
   * @param {Object} chat
   * @param {number} userId
   * @returns {Promise<boolean>}
   */
  async function isChatAdmin(chat, userId) {
    const key = `${chat.id}:${userId}`;
    const cached = adminCache.get(key);
    if (cached != null && d.now() - cached.at < ADMIN_CACHE_MS) return cached.admin;
    let admin = false;
    try {
      const member = await api('getChatMember', { chat_id: chat.id, user_id: userId });
      admin = ADMIN_STATUSES.has(member?.status);
    } catch (error) {
      logger.warn(`Telegram actions: could not check whether ${userId} is an admin of ${chat.id}: ${error.message}`);
    }
    adminCache.set(key, { admin, at: d.now() });
    return admin;
  }

  /**
   * Whether the sender of a reply or the presser of a button may act in this chat.
   *
   * @param {Object} chat
   * @param {Object|undefined} from - The Telegram user, absent for channel posts.
   * @param {Object|undefined} senderChat - Set for channel posts and anonymous group admins.
   * @param {import('./telegramActions.js').TelegramActions} actions
   * @returns {Promise<boolean>}
   */
  async function mayAct(chat, from, senderChat, actions) {
    // Posting into a channel, or writing as the group itself, is only open to its admins. Telegram
    // does not say which admin it was, so an allow-list cannot be checked here.
    if (senderChat != null && String(senderChat.id) === String(chat.id)) return true;
    if (from == null || from.is_bot) return false;
    if (actions.allowedUserIds.length > 0 && !actions.allowedUserIds.includes(String(from.id))) return false;
    if (chat.type === 'private') return String(chat.id) === String(from.id);
    return isChatAdmin(chat, from.id);
  }

  /**
   * The listing message a chat message points at, with the channel and actions that apply to it.
   *
   * @param {Object} chat
   * @param {number} messageId
   * @returns {Promise<{record: import('../storage/telegramMessageStorage.js').TelegramMessage, actions: import('./telegramActions.js').TelegramActions}|null>}
   */
  async function lookup(chat, messageId) {
    const record = await d.findTelegramMessage(chat.id, messageId);
    if (record == null) return null;
    const channel = channels().get(record.channelId);
    if (channel == null) return null;
    return { record, actions: actionsOf(channel.fields) };
  }

  /**
   * @param {Object} record
   * @returns {Promise<Object|null>} The user acting on Fredy's side: the owner of the listing's job.
   */
  async function actingUser(record) {
    if (record.ownerId == null) return null;
    return d.getUser(record.ownerId);
  }

  /**
   * @param {Object} chat
   * @returns {boolean} True when the chat is a public channel; warns once per chat.
   */
  function refusePublic(chat) {
    if (!isPublicChannel(chat)) return false;
    if (!warnedPublic.has(String(chat.id))) {
      warnedPublic.add(String(chat.id));
      logger.warn(`Telegram actions are not supported in public channels (@${chat.username}). Ignoring its updates.`);
    }
    return true;
  }

  /**
   * @param {string} id - callback_query id.
   * @param {string} [text]
   * @param {boolean} [alert]
   */
  async function answer(id, text, alert = false) {
    try {
      await api('answerCallbackQuery', {
        callback_query_id: id,
        ...(text ? { text } : {}),
        ...(alert ? { show_alert: true } : {}),
      });
    } catch (error) {
      logger.debug(`Telegram actions: answerCallbackQuery failed: ${error.message}`);
    }
  }

  /**
   * @param {Object} message
   * @param {Object} replyMarkup
   */
  async function setKeyboard(message, replyMarkup) {
    await api('editMessageReplyMarkup', {
      chat_id: message.chat.id,
      message_id: message.message_id,
      reply_markup: replyMarkup,
    });
  }

  /**
   * Take the listing's message out of the chat, or, where Telegram no longer lets the bot (older
   * than 48 hours), leave it with a button saying the listing is gone.
   *
   * @param {Object} message
   */
  async function retireMessage(message) {
    try {
      await api('deleteMessage', { chat_id: message.chat.id, message_id: message.message_id });
      await d.removeTelegramMessage(message.chat.id, message.message_id);
      return;
    } catch (error) {
      logger.debug(`Telegram actions: could not delete message, marking it instead: ${error.message}`);
    }
    try {
      await setKeyboard(message, deletedKeyboard());
    } catch (error) {
      logger.warn(`Telegram actions: could not mark message as deleted: ${error.message}`);
    }
  }

  /**
   * @param {Object} query - A Telegram CallbackQuery.
   */
  async function handleCallback(query) {
    const data = query.data;
    if (typeof data !== 'string' || !data.startsWith(CALLBACK_PREFIX)) return;
    const message = query.message;
    // An "inaccessible message" (date 0) carries no content Fredy could act on.
    if (message == null || message.date === 0 || message.chat == null) {
      return answer(query.id, 'This message is too old to act on.');
    }
    if (refusePublic(message.chat)) return answer(query.id, 'Not available in public channels.');
    if (data === CALLBACK.NOOP) return answer(query.id);

    const found = await lookup(message.chat, message.message_id);
    if (found == null || !found.actions.deleteButton) {
      return answer(query.id, 'Fredy no longer knows this listing.');
    }
    if (!(await mayAct(message.chat, query.from, null, found.actions))) {
      return answer(query.id, 'Only admins of this chat can do that.', true);
    }

    if (data === CALLBACK.DELETE) {
      await setKeyboard(message, confirmDeleteKeyboard()).catch((e) => logger.warn(e.message));
      return answer(query.id);
    }
    if (data === CALLBACK.DELETE_CANCEL) {
      await setKeyboard(message, listingKeyboard(found.actions)).catch((e) => logger.warn(e.message));
      return answer(query.id, 'Kept');
    }
    if (data === CALLBACK.DELETE_CONFIRM) {
      const user = await actingUser(found.record);
      if (user == null) return answer(query.id, 'The owner of this listing no longer exists.', true);
      const result = await d.deleteListingsFor(user, [found.record.listingId]);
      if (!result.ok) return answer(query.id, result.error ?? 'Could not delete the listing.', true);
      await retireMessage(message);
      return answer(query.id, 'Deleted in Fredy');
    }
    return answer(query.id);
  }

  /**
   * A message in a chat (or a channel post). Only replies to a listing message become notes.
   *
   * @param {Object} message
   */
  async function handleMessage(message) {
    const replyTo = message.reply_to_message;
    if (replyTo == null || message.chat == null) return;
    const text = typeof message.text === 'string' ? message.text.trim() : '';
    if (text === '' || text.startsWith('/')) return;
    if (refusePublic(message.chat)) return;

    const found = await lookup(message.chat, replyTo.message_id);
    if (found == null || !found.actions.notes) return;
    if (!(await mayAct(message.chat, message.from, message.sender_chat, found.actions))) return;

    const user = await actingUser(found.record);
    if (user == null) return;
    const listing = await d.getListingById(found.record.listingId, user.id, user.isAdmin === true, {
      includeGeometry: false,
    });
    if (listing == null) return react(message, '🤷');

    const next = appendNote(listing.notes, noteLine(text, authorOf(message), message.date));
    if (next.length > MAX_LISTING_NOTES_LENGTH) {
      logger.warn(`Telegram actions: note for listing ${listing.id} not saved, it would exceed the notes limit.`);
      return react(message, '👎');
    }
    const saved = await d.setListingNotesFor(user, listing.id, next);
    if (!saved.ok) {
      logger.warn(`Telegram actions: note for listing ${listing.id} not saved: ${saved.error}`);
      return react(message, '👎');
    }

    if (found.actions.cleanupReplies) {
      try {
        await api('deleteMessage', { chat_id: message.chat.id, message_id: message.message_id });
        await react(replyTo, '✍');
        return;
      } catch (error) {
        logger.debug(`Telegram actions: could not remove the note reply: ${error.message}`);
      }
    }
    await react(message, '👍');
  }

  /**
   * Mark a message with a reaction. Best effort: a chat may have reactions switched off.
   *
   * @param {Object} message
   * @param {string} emoji
   */
  async function react(message, emoji) {
    try {
      await api('setMessageReaction', {
        chat_id: message.chat?.id,
        message_id: message.message_id,
        reaction: [{ type: 'emoji', emoji }],
      });
    } catch (error) {
      logger.debug(`Telegram actions: could not react: ${error.message}`);
    }
  }

  return {
    async handleUpdate(update) {
      try {
        if (update.callback_query) return await handleCallback(update.callback_query);
        const message = update.message ?? update.channel_post;
        if (message) return await handleMessage(message);
      } catch (error) {
        logger.error(`Telegram actions: update ${update.update_id} failed: ${error.message}`);
      }
    },
  };
}
