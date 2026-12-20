/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * `telegram_message`: which listing a Telegram message Fredy sent is about.
 *
 * Telegram actions (a delete button, a reply that becomes a note) arrive as updates that name a
 * chat and a message, never a listing, so Fredy keeps the link itself. Message ids are unique per
 * chat, whoever sent them, so chat and message id together are the key. `channel_id` says which
 * stored channel (and therefore which bot token) sent it.
 *
 * Both foreign keys cascade: a hard deleted listing or a deleted channel takes its rows along, and
 * no other code has to know this table exists.
 *
 * @param {{ dialect: 'sqlite' | 'postgres', execute: Function }} tx
 */
export async function up(tx) {
  const int = tx.dialect === 'postgres' ? 'BIGINT' : 'INTEGER';
  await tx.execute(`CREATE TABLE telegram_message
  (
    chat_id    TEXT    NOT NULL,
    message_id ${int}  NOT NULL,
    listing_id TEXT    NOT NULL,
    channel_id TEXT    NOT NULL,
    sent_at    ${int}  NOT NULL,
    PRIMARY KEY (chat_id, message_id),
    FOREIGN KEY (listing_id) REFERENCES listings (id) ON DELETE CASCADE,
    FOREIGN KEY (channel_id) REFERENCES configured_adapter (id) ON DELETE CASCADE
  )`);
  await tx.execute(`CREATE INDEX idx_telegram_message_listing ON telegram_message (listing_id)`);
  await tx.execute(`CREATE INDEX idx_telegram_message_sent_at ON telegram_message (sent_at)`);
}
