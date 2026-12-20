### Telegram Adapter

Use this adapter to send notifications to Telegram via a bot. You will need:
- A Telegram Bot token (from BotFather)
- A chat ID (where messages will be sent)
- Optionally: a thread ID if you want to post into a specific forum topic in a group

#### Create a bot
Create a bot with BotFather: open https://telegram.me/BotFather on your phone or in Telegram Desktop and follow the instructions to get your bot token.

#### Getting the chat ID
A Telegram bot cannot message a user first; you must create a conversation (or add the bot to a group/channel) so Telegram assigns a chat the bot can access.

Steps:
1. Start a chat with your bot in Telegram (or add the bot to your group/supergroup/channel) and send any message.
2. Fetch recent updates from the Bot API:
   ```
   curl -X GET "https://api.telegram.org/bot{YOUR_TELEGRAM_TOKEN}/getUpdates"
   ```
3. In the JSON response, find the message that you just sent and read `message.chat.id`. That value is your `chatId`.
   - Private chats: `chat.id` is a positive number
   - Groups/supergroups: `chat.id` is a negative number

**Multiple recipients:** To notify several users individually, enter a comma-separated list of chat IDs in the Chat Id field, e.g. `123456789, 987654321`. Each recipient receives the same messages and gets its own independent rate-limit window. This avoids having to create a group and add the bot to it.

Keep your bot token secret. If `getUpdates` returns an empty list, send a new message and try again, or make sure your bot’s privacy settings allow it to see group messages when used in groups.

#### Getting the thread ID (this is optional to be used for forum topics)
If you want messages to appear inside a specific forum topic of a supergroup with Topics enabled, you also need a thread ID. In the Telegram Bot API this is called `message_thread_id`.

When you need it:
- Required only for supergroups with Topics enabled when targeting a topic
- Not used for private chats, basic groups without Topics, or channels

Steps to obtain it:
1. In your supergroup, enable Topics (Group settings → Manage group → Topics → Enable). Now add a new topic.
2. Add your created bot to the topic. (Click on the bot and on "Add to group")
3. Open the desired topic (or create a new one) and send any message inside that topic.
4. Call `getUpdates` again:
   ```
   curl -X GET "https://api.telegram.org/bot{YOUR_TELEGRAM_TOKEN}/getUpdates"
   ```
4. In the update for the message you sent inside the topic, read `message.message_thread_id`. That number is your `threadId` for this topic.

Example (truncated):
```
{
  "message": {
    "chat": { "id": -1001234567890, "type": "supergroup" },
    "message_thread_id": 42,
    "text": "hello from the topic"
  }
}
```
Use `chat.id` as `chatId` and `message_thread_id` as `threadId` in your configuration.

#### Custom API url (optional)

If you run a Telegram API relay or a local Bot API server, put its base url into the **API Url** field, e.g. `https://telegram.example.com`. Fredy then calls `<your url>/bot<token>/<method>` instead of the official endpoint. A path prefix is allowed, trailing slashes are ignored.

Leave the field empty to use `https://api.telegram.org`. If the value is not a valid `http`/`https` url, Fredy logs a warning and falls back to the official endpoint, so notifications keep working.

More details about bots and BotFather: https://core.telegram.org/bots#botfather

### Price changes

This adapter also reports **price changes** when price tracking is enabled (Settings > Price tracking, off by default). A price change notification carries the old price, the new price and the percentage, and says whether the price went up or down. Changes smaller than the configured threshold are recorded in the listing's price history but are not sent, so rounding noise does not reach you.

### Actions (optional)

With actions, you can handle a listing right from Telegram, without opening Fredy. All actions are **off by default**. A channel with no action switched on sends exactly the same messages as before.

- **Delete button** puts a 🗑 button under each listing. It asks for confirmation, then deletes the listing in Fredy (the same delete as in the interface) and removes the message. Telegram lets a bot remove its messages only for 48 hours. For older messages, the button changes to "🗑 Deleted in Fredy" instead.
- **Notes from replies**: reply to a listing message and the text is added to the listing's notes, as `[20 Dec 14:03 · Name] your text`. Replies that start with `/` are ignored. Fredy reacts with 👍 once the note is saved.
- **Remove replies once saved** deletes your reply after saving it and marks the listing message with ✍, which keeps the chat tidy.
- **Allowed Telegram user ids** lets only these people act, as a comma-separated list. Leave it empty to allow every admin of the chat.

Where actions work, and who may use them:

| Chat | Who can act |
|---|---|
| Direct chat with the bot | You |
| Group / supergroup | Its creator and admins. The bot checks this with Telegram. |
| Private channel | Only admins can post, so any reply comes from an admin. Button taps are checked like in a group. |
| Public channel (has an @username) | **Not supported.** Fredy sends no buttons there and ignores replies. |

In a channel, a reply is posted as the channel itself. Telegram only tells Fredy who wrote it if **Sign messages** is on in the channel settings. Otherwise, notes are signed with the channel's name.

To receive button taps and replies, Fredy keeps a connection open to Telegram (long polling, `getUpdates`) for each bot that has an action on. This needs no public URL. It does mean **Fredy must be the only app reading this bot's updates**. If the bot has a webhook, or another program polls it, Telegram refuses one of them. Fredy logs an error and leaves the other app alone. When in doubt, create a separate bot for Fredy.

Fredy remembers which message belongs to which listing for 90 days. Telegram keeps undelivered updates for 24 hours, so taps and replies made while Fredy is down for longer than that are lost.
