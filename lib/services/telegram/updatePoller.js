/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import logger from '../logger.js';
import { getAllChannels } from '../storage/configuredAdapterStorage.js';
import { purgeTelegramMessagesBefore } from '../storage/telegramMessageStorage.js';
import { isInMaintenance } from '../storage/migration/maintenance.js';
import { resolveApiUrl } from '../../notification/adapter/telegram.js';
import { actionsOf } from './telegramActions.js';
import { createTelegramApi } from './telegramApi.js';
import { createActionHandler } from './actionHandler.js';

/** How often the stored channels are read again, so switching actions on or off needs no restart. */
const SYNC_INTERVAL_MS = 60 * 1000;
/** Long-poll wait Telegram holds a getUpdates call open for, in seconds. */
const LONG_POLL_SECONDS = 50;
const MAX_BACKOFF_MS = 60 * 1000;
/** Messages older than this are forgotten; nobody acts on a listing post this old. */
const MESSAGE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const ALLOWED_UPDATES = ['message', 'channel_post', 'callback_query'];

/**
 * @typedef {Object} Poller
 * @property {string} key - token + api url.
 * @property {Map<string, {id: string, fields: Record<string, any>}>} channels
 * @property {AbortController} abort
 * @property {Promise<void>} done
 */

/** @type {Map<string, Poller>} */
const pollers = new Map();
let syncTimer = null;
let lastPurgeAt = 0;

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/**
 * The Telegram channels that want actions, grouped by the bot (token and api url) that serves them.
 *
 * @param {Array<{id: string, adapterId: string, fields: Record<string, any>}>} allChannels
 * @returns {Map<string, {token: string, apiUrl: string, channels: Map<string, any>}>}
 */
export function groupChannelsByBot(allChannels) {
  const bots = new Map();
  for (const channel of allChannels) {
    if (channel.adapterId !== 'telegram') continue;
    const token = typeof channel.fields?.token === 'string' ? channel.fields.token.trim() : '';
    if (token === '' || !actionsOf(channel.fields).any) continue;
    const apiUrl = resolveApiUrl(channel.fields?.apiUrl);
    const key = `${apiUrl}|${token}`;
    if (!bots.has(key)) bots.set(key, { token, apiUrl, channels: new Map() });
    bots.get(key).channels.set(channel.id, channel);
  }
  return bots;
}

/**
 * Long-poll one bot until aborted.
 *
 * Telegram hands every update to one consumer only. If something else polls this bot, or a webhook
 * is set, this loop says so in the log and keeps trying at a slow pace instead of fighting over the
 * updates or removing the webhook: that other consumer is not Fredy's to break.
 *
 * @param {Poller} poller
 * @param {(method: string, body?: object, options?: object) => Promise<any>} api
 */
async function runLoop(poller, api) {
  const { signal } = poller.abort;
  const handler = createActionHandler({ api, channels: () => poller.channels });
  let offset = 0;
  let backoff = 1000;
  let warnedConflict = false;

  while (!signal.aborted) {
    if (isInMaintenance()) {
      await sleep(5000, signal);
      continue;
    }
    try {
      const updates = await api(
        'getUpdates',
        { offset, timeout: LONG_POLL_SECONDS, allowed_updates: ALLOWED_UPDATES },
        { timeoutMs: (LONG_POLL_SECONDS + 15) * 1000, signal },
      );
      backoff = 1000;
      warnedConflict = false;
      for (const update of updates ?? []) {
        offset = Math.max(offset, update.update_id + 1);
        await handler.handleUpdate(update);
      }
    } catch (error) {
      if (signal.aborted) break;
      if (error.code === 409) {
        if (!warnedConflict) {
          logger.error(
            'Telegram actions: this bot already has a webhook or another app reading its updates, so Fredy cannot receive taps and replies. ' +
              'Use a bot token of its own for Fredy, or switch the Telegram actions off for this channel.',
          );
          warnedConflict = true;
        }
        await sleep(MAX_BACKOFF_MS, signal);
        continue;
      }
      if (error.code === 401 || error.code === 404) {
        logger.error(`Telegram actions: the bot token was refused (${error.code}). Polling stops until it is changed.`);
        await sleep(MAX_BACKOFF_MS * 10, signal);
        continue;
      }
      const wait = error.retryAfter != null ? error.retryAfter * 1000 : backoff;
      logger.warn(`Telegram actions: getUpdates failed, retrying in ${Math.round(wait / 1000)}s: ${error.message}`);
      await sleep(wait, signal);
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    }
  }
}

/**
 * Bring the running pollers in line with the stored channels: start one for each bot that gained
 * actions, stop the ones whose bot lost them, and hand the rest their channels' current settings.
 *
 * @param {Object} [options]
 * @param {() => Promise<any[]>} [options.loadChannels]
 * @param {(params: {token: string, apiUrl: string}) => Function} [options.apiFactory]
 * @returns {Promise<number>} The number of pollers running afterwards.
 */
export async function syncTelegramPollers({ loadChannels = getAllChannels, apiFactory = createTelegramApi } = {}) {
  let bots;
  try {
    bots = groupChannelsByBot(await loadChannels());
  } catch (error) {
    logger.warn(`Telegram actions: could not read the notification channels: ${error.message}`);
    return pollers.size;
  }

  for (const [key, poller] of pollers) {
    if (!bots.has(key)) {
      poller.abort.abort();
      pollers.delete(key);
    }
  }
  for (const [key, bot] of bots) {
    const running = pollers.get(key);
    if (running) {
      running.channels = bot.channels;
      continue;
    }
    /** @type {Poller} */
    const poller = { key, channels: bot.channels, abort: new AbortController(), done: null };
    poller.done = runLoop(poller, apiFactory({ token: bot.token, apiUrl: bot.apiUrl })).catch((error) =>
      logger.error(`Telegram actions: poller stopped: ${error.message}`),
    );
    pollers.set(key, poller);
    logger.info(`Telegram actions: listening for taps and replies (${bot.channels.size} channel(s)).`);
  }

  if (Date.now() - lastPurgeAt > PURGE_INTERVAL_MS) {
    lastPurgeAt = Date.now();
    purgeTelegramMessagesBefore(Date.now() - MESSAGE_RETENTION_MS).catch((error) =>
      logger.debug(`Telegram actions: purge failed: ${error.message}`),
    );
  }
  return pollers.size;
}

/**
 * Start the Telegram actions: sync now and again every minute. Does nothing visible, and polls
 * nothing, while no Telegram channel has an action switched on.
 *
 * @returns {Promise<void>}
 */
export async function initTelegramActions() {
  await syncTelegramPollers();
  if (syncTimer == null) {
    syncTimer = setInterval(() => {
      syncTelegramPollers();
    }, SYNC_INTERVAL_MS);
    syncTimer.unref?.();
  }
}

/**
 * Stop every poller and the sync timer. For tests and shutdown.
 *
 * @returns {Promise<void>}
 */
export async function stopTelegramActions() {
  if (syncTimer != null) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
  const running = [...pollers.values()];
  pollers.clear();
  for (const poller of running) poller.abort.abort();
  await Promise.all(running.map((poller) => poller.done));
}
