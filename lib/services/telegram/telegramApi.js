/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fetch from 'node-fetch';

/**
 * A Telegram Bot API error, with Telegram's own code and description kept apart from the message.
 */
export class TelegramApiError extends Error {
  /**
   * @param {string} method
   * @param {number} code - Telegram's `error_code`, or the HTTP status when the body had none.
   * @param {string} description
   * @param {number|undefined} retryAfter - Seconds, on a 429.
   */
  constructor(method, code, description, retryAfter) {
    super(`Telegram '${method}' failed (${code}): ${description}`);
    this.name = 'TelegramApiError';
    this.method = method;
    this.code = code;
    this.description = description;
    this.retryAfter = retryAfter;
  }
}

/**
 * A minimal Bot API client for the action handler and the update poller.
 *
 * The notification adapter keeps its own throttled sender: it sends in bursts and has to respect
 * the per-chat limit. Actions are one call per tap or reply, which never comes near it.
 *
 * @param {Object} params
 * @param {string} params.token
 * @param {string} params.apiUrl - Base url without trailing slash.
 * @returns {(method: string, body?: object, options?: {timeoutMs?: number, signal?: AbortSignal}) => Promise<any>}
 *   Resolves with Telegram's `result`.
 */
export function createTelegramApi({ token, apiUrl }) {
  return async function call(method, body = {}, { timeoutMs = 30_000, signal } = {}) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await fetch(`${apiUrl}/bot${token}/${method}`, {
      method: 'post',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (!res.ok || parsed?.ok !== true) {
      throw new TelegramApiError(
        method,
        parsed?.error_code ?? res.status,
        parsed?.description ?? text.slice(0, 200),
        parsed?.parameters?.retry_after,
      );
    }
    return parsed.result;
  };
}
