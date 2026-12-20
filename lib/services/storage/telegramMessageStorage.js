/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import db from './db.js';

/**
 * @typedef {Object} TelegramMessage
 * @property {string} chatId
 * @property {number} messageId
 * @property {string} listingId
 * @property {string} channelId - The configured_adapter row that sent it.
 * @property {number} sentAt - Epoch milliseconds.
 * @property {string|null} [ownerId] - The user owning the listing's job; set by {@link findTelegramMessage}.
 */

/**
 * Remember which listing a sent Telegram message is about.
 *
 * A message sent twice for the same listing (a price change after the new-listing message) is two
 * rows, one per message. A repeated message id in the same chat cannot happen on Telegram; should
 * it, the first row wins.
 *
 * @param {Object} params
 * @param {string|number} params.chatId
 * @param {number} params.messageId
 * @param {string} params.listingId
 * @param {string} params.channelId
 * @param {number} [params.sentAt]
 * @returns {Promise<void>}
 */
export const recordTelegramMessage = async ({ chatId, messageId, listingId, channelId, sentAt = Date.now() }) => {
  await db.execute(
    `INSERT INTO telegram_message (chat_id, message_id, listing_id, channel_id, sent_at)
     VALUES (@chatId, @messageId, @listingId, @channelId, @sentAt)
     ON CONFLICT (chat_id, message_id) DO NOTHING`,
    { chatId: String(chatId), messageId, listingId, channelId, sentAt },
  );
};

/**
 * The listing a Telegram message is about, or null for a message Fredy did not record.
 *
 * @param {string|number} chatId
 * @param {number} messageId
 * @returns {Promise<TelegramMessage|null>}
 */
export const findTelegramMessage = async (chatId, messageId) => {
  const row = await db.get(
    `SELECT t.chat_id AS "chatId", t.message_id AS "messageId", t.listing_id AS "listingId",
            t.channel_id AS "channelId", t.sent_at AS "sentAt", j.user_id AS "ownerId"
       FROM telegram_message t
       JOIN listings l ON l.id = t.listing_id
       LEFT JOIN jobs j ON j.id = l.job_id
      WHERE t.chat_id = @chatId AND t.message_id = @messageId`,
    { chatId: String(chatId), messageId },
  );
  if (row == null) return null;
  return { ...row, messageId: Number(row.messageId), sentAt: Number(row.sentAt) };
};

/**
 * Forget one message, once it has been deleted on Telegram.
 *
 * @param {string|number} chatId
 * @param {number} messageId
 * @returns {Promise<void>}
 */
export const removeTelegramMessage = async (chatId, messageId) => {
  await db.execute(`DELETE FROM telegram_message WHERE chat_id = @chatId AND message_id = @messageId`, {
    chatId: String(chatId),
    messageId,
  });
};

/**
 * Forget messages sent before a point in time. Nobody replies to a months-old listing post, and
 * the table would otherwise grow with every notification for as long as the listing is kept.
 *
 * @param {number} before - Epoch milliseconds.
 * @returns {Promise<number>} Rows removed.
 */
export const purgeTelegramMessagesBefore = async (before) => {
  const res = await db.execute(`DELETE FROM telegram_message WHERE sent_at < @before`, { before });
  return res?.changes ?? 0;
};
