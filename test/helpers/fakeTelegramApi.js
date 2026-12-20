/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import http from 'node:http';

/**
 * A stand-in for the Telegram Bot API on a local port, spoken to over real HTTP, so the adapter, the
 * update poller and the action handler can be tested end to end through the adapter's `apiUrl`.
 *
 * It keeps what was called, numbers the messages it is sent, and hands out updates a test queues
 * through a long-polling `getUpdates` that behaves like Telegram's: it holds the request until an
 * update arrives and confirms everything below `offset`.
 *
 * @param {Object} [options]
 * @param {Record<string, Object>} [options.chats] - `getChat` answers by chat id.
 * @param {(chatId: string, userId: number) => string} [options.memberStatus] - `getChatMember` status.
 * @param {(body: Object) => boolean} [options.canDelete] - Whether `deleteMessage` succeeds.
 * @returns {Promise<{url: string, calls: Array<{token: string, method: string, body: any}>,
 *   push: (update: Object) => void, waitFor: (method: string, predicate?: (body: any) => boolean, timeoutMs?: number) => Promise<any>,
 *   close: () => Promise<void>}>}
 */
export async function startFakeTelegramApi({
  chats = {},
  memberStatus = () => 'administrator',
  canDelete = () => true,
} = {}) {
  const calls = [];
  const updates = [];
  let nextUpdateId = 1;
  let nextMessageId = 100;
  /** @type {Array<() => void>} */
  let waiters = [];
  let callListeners = [];

  const reply = (res, status, payload) => {
    if (res.writableEnded) return;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  const ok = (res, result) => reply(res, 200, { ok: true, result });
  const fail = (res, code, description) => reply(res, code, { ok: false, error_code: code, description });

  const readBody = async (req) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    if ((req.headers['content-type'] ?? '').includes('application/json')) return raw ? JSON.parse(raw) : {};
    return { raw };
  };

  const server = http.createServer(async (req, res) => {
    const match = req.url.match(/^\/bot([^/]+)\/(\w+)$/);
    if (!match) return fail(res, 404, 'Not Found');
    const [, token, method] = match;
    const body = await readBody(req);
    const call = { token, method, body };
    calls.push(call);
    for (const listener of callListeners) listener(call);

    switch (method) {
      case 'sendMessage':
      case 'sendPhoto':
        return ok(res, {
          message_id: nextMessageId++,
          date: Math.floor(Date.now() / 1000),
          chat: chats[String(body.chat_id)] ?? { id: Number(body.chat_id), type: 'channel', title: 'Chat' },
        });
      case 'getChat': {
        const chat = chats[String(body.chat_id)];
        return chat ? ok(res, chat) : fail(res, 400, 'Bad Request: chat not found');
      }
      case 'getChatMember':
        return ok(res, { status: memberStatus(String(body.chat_id), body.user_id), user: { id: body.user_id } });
      case 'deleteMessage':
        return canDelete(body) ? ok(res, true) : fail(res, 400, "Bad Request: message can't be deleted");
      case 'answerCallbackQuery':
      case 'editMessageReplyMarkup':
      case 'setMessageReaction':
        return ok(res, true);
      case 'getUpdates': {
        const offset = Number(body.offset ?? 0);
        while (updates.length > 0 && updates[0].update_id < offset) updates.shift();
        if (updates.length > 0) return ok(res, [...updates]);
        // Long poll: answer when an update arrives, or empty when the client goes away.
        const wake = () => ok(res, [...updates]);
        waiters.push(wake);
        res.on('close', () => {
          waiters = waiters.filter((w) => w !== wake);
        });
        return undefined;
      }
      default:
        return fail(res, 404, `Not Found: method ${method}`);
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    push(update) {
      updates.push({ update_id: nextUpdateId++, ...update });
      const woken = waiters;
      waiters = [];
      for (const wake of woken) wake();
    },
    waitFor(method, predicate = () => true, timeoutMs = 5000) {
      const found = calls.find((c) => c.method === method && predicate(c.body));
      if (found) return Promise.resolve(found.body);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          callListeners = callListeners.filter((l) => l !== listener);
          reject(new Error(`fake Telegram: no '${method}' call within ${timeoutMs}ms`));
        }, timeoutMs);
        const listener = (call) => {
          if (call.method !== method || !predicate(call.body)) return;
          clearTimeout(timer);
          callListeners = callListeners.filter((l) => l !== listener);
          resolve(call.body);
        };
        callListeners.push(listener);
      });
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
