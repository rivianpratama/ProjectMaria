# Linq AI Agent Example

![Demo Screenshot](demo.png)

**Try it yourself!** Text **[+1 (415) 870-7772](sms:+14158707772)** to chat with Claude Sullivan, our AI agent running on the Linq Blue API.

---

## Build Your Own Agent

Want to build your own AI agent with iMessage? **[Sign up for Linq's free sandbox](https://linqapp.com)** and start building in minutes. No credit card required.

---

A demo app showcasing the [Linq Blue v3 API](https://apidocs.linqapp.com). It bridges incoming iMessage/RCS/SMS messages to large language models, letting people chat with an AI assistant over text.

The app runs **two independent agents** off the same codebase, each on its own webhook endpoint:

| Agent | Persona | Model | Endpoint |
|-------|---------|-------|----------|
| **Claude** | "Claude Sullivan" — a helpful, casual Anthropic assistant | Claude (Anthropic) | `POST /webhook` |
| **Maria** | "Maria" — an emotionally-attuned conversational character | Deepseek (`deepseek-chat`) | `POST /webhook/deepseek` |

Both agents share the same messaging plumbing (webhook handling, conversation memory, human-like send pacing, group-chat logic) but differ in model, system prompt, and which tools they expose.

## Features

- **Conversational AI responses** - Chat with Claude or Maria over iMessage/RCS/SMS
- **Web search** (Claude only) - Real-time info (weather, news, sports, etc.)
- **Image generation** (Claude only) - Ask Claude to draw/create images via DALL-E 3
- **Image analysis** (Claude only) - Send photos and Claude describes/analyzes them; Maria politely notes she can't see images
- **Voice memo transcription** - Transcribes voice memos via OpenAI Whisper (both agents)
- **iMessage reactions** - Standard tapbacks OR any custom emoji
- **iMessage effects** - Screen effects (fireworks, confetti) or bubble effects (slam, loud)
- **Text decorations** - iMessage-only styling/animations (`{bold:...}`, `{shake:...}`, etc.)
- **Typing indicators** - Shows typing while the agent thinks
- **Typing awareness** - Detects when the *user* is typing and pauses sending until they're done
- **Human-like send pacing** - Splits replies into multiple short bubbles, simulates realistic typing time, and adds natural delays
- **Message batching** - Debounces rapid-fire messages and processes them together as one prompt
- **Conversation memory** - Remembers context per chat (DynamoDB, 1 hour TTL)
- **User profiles** - Remembers names and facts about people permanently
- **Contact card sharing** - Shares the bot's contact card on the first message and periodically after
- **Group chat awareness** - Detects group chats and adjusts behavior
- **Smart group chat filtering** - A fast classifier decides whether the agent should respond, react, or ignore
- **Group chat management** - Rename the chat, set its icon (Claude only), or remove members
- **Message threading** - Continues conversation threads when users reply
- **Platform awareness** - Knows if the conversation is iMessage, RCS, or SMS and adapts available features

## Quick Start

1. Create a `.env` file in the project root and fill in your keys (see [Configuration](#configuration)).

2. Install dependencies:
   ```bash
   npm install
   ```

3. Start the app:
   ```bash
   npm run dev
   ```

4. Expose locally with ngrok:
   ```bash
   ngrok http 3000
   ```

5. In Linq Blue, point your webhook at the ngrok URL:
   - `https://<your-ngrok>.ngrok.app/webhook` for the **Claude** agent
   - `https://<your-ngrok>.ngrok.app/webhook/deepseek` for the **Maria** agent

   Then text your Linq Blue number!

## Configuration

Environment variables in `.env`:

| Variable | Description |
|----------|-------------|
| `ANTHROPIC_API_KEY` | Claude API key from Anthropic (Claude agent) |
| `DEEPSEEK_API_KEY` | Deepseek API key (Maria agent) |
| `OPENAI_API_KEY` | OpenAI API key for Whisper (voice) and DALL-E (images) |
| `LINQ_API_TOKEN` | Linq Blue partner API token |
| `LINQ_API_BASE_URL` | Linq API base URL (default: `https://api.linqapp.com/api/partner/v3`) |
| `PORT` | Server port (default: 3000) |
| `LINQ_AGENT_BOT_NUMBERS` | Linq Blue phone numbers this bot runs on (comma-separated) |
| `IGNORED_SENDERS` | Sender numbers to skip (comma-separated) |
| `ALLOWED_SENDERS` | If set, only respond to these senders (for local dev) |
| `NODE_ENV` | Set to `production` to disable verbose payload logging |
| `DYNAMODB_TABLE_NAME` | DynamoDB table for conversation storage (default: `linq-blue-agent-example`) |

> **Note:** AWS credentials are read from the standard AWS environment/credential chain (region `us-east-1`). If DynamoDB is unavailable, the app automatically falls back to in-memory storage so you can still run locally.

## Commands

Users can send these commands via iMessage (handled by both agents):
- `/clear` - Clear conversation history (start fresh)
- `/forget me` - Erase user profile (name + facts the agent has learned)
- `/help` - Show available commands

## Agent Tools

Tools are exposed to the model so it can take messaging actions. Group-chat-only tools are added dynamically when the chat has more than two participants.

| Tool | Claude | Maria | Notes |
|------|:------:|:-----:|-------|
| `send_reaction` | ✅ | ✅ | Standard tapbacks OR any custom emoji |
| `send_effect` | ✅ | ✅ | Screen or bubble iMessage effects |
| `remember_user` | ✅ | ✅ | Saves a name/fact about someone (persists forever) |
| `web_search` | ✅ | ❌ | Anthropic server-side web search |
| `generate_image` | ✅ | ❌ | DALL-E 3 image generation |
| `set_group_chat_icon` | ✅ | ❌ | Group-chat only; DALL-E generated icon |
| `rename_group_chat` | ✅ | ✅ | Group-chat only |
| `remove_member` | ✅ | ✅ | Group-chat only; kick a participant |

### Message Effects

**Screen Effects** (full-screen animations): confetti, fireworks, lasers, balloons, sparkles, celebration, hearts, love, happy_birthday, echo, spotlight

**Bubble Effects** (message animations): slam (impact), loud (big text), gentle (soft), invisible_ink (hidden until swiped)

### Text Decorations (iMessage only)

Styles: `{bold:text}`, `{italic:text}`, `{underline:text}`, `{strikethrough:text}`
Animations: `{shake:text}`, `{explode:text}`, `{ripple:text}`, `{bloom:text}`, `{jitter:text}`, `{nod:text}`, `{big:text}`, `{small:text}`

## Architecture

```
[User] --iMessage/RCS/SMS--> [Linq Blue] --webhook--> [This App] --API--> [Claude / Deepseek]
                                                          |                      |
                                                          |    <----- tools <----|
                                                          |    (reactions, effects,
                                                          |     web search, images,
                                                          |     group management)
                                                          |                      v
                                                          |                  [OpenAI]
                                                          |              (DALL-E, Whisper)
                                                          v
[User] <--iMessage-- [Linq Blue] <--API--------- [Reply + Images + Reactions]
```

### Flow

1. User sends a message to a Linq Blue number.
2. Linq sends a `message.received` webhook to `/webhook` (Claude) or `/webhook/deepseek` (Maria).
3. The message is added to a per-chat queue and a debounce timer starts (default 5s). Rapid follow-up messages are batched into a single prompt.
4. If the user is typing (via typing-indicator webhooks), sending is paused until they go quiet.
5. The app marks the chat as read, starts a typing indicator, fetches chat info, and loads the sender's profile (in parallel). It periodically shares the bot's contact card.
6. It detects whether this is a group chat (>2 participants).
7. **If group chat**: a fast classifier decides whether to respond, react, or ignore.
8. The app sends the message (+ images/voice transcript + context) to the model.
9. The model may use tools (web search, reactions, effects, image generation, group management).
10. The text reply is split into multiple short bubbles and sent back with human-like typing delays.

### Human-Like Behavior

To feel like a real person texting, the app:
- **Batches** messages that arrive close together and answers them in one go.
- **Pauses** outgoing messages while the user is actively typing, then waits for a quiet window before replying.
- **Splits** responses into multiple short bubbles (on `---` delimiters and newlines).
- **Simulates typing time** per bubble based on a words-per-minute estimate, with small random delays between bubbles.

### Group Chat Smart Filtering

In group chats, the agent doesn't respond to every message. A fast classifier call (Haiku for Claude, `deepseek-chat` for Maria) determines what the agent should do:

**Three possible actions:**
1. **respond** - Send a full text reply
2. **react** - Just send a tapback reaction
3. **ignore** - Do nothing

It biases toward **respond** when the agent is mentioned (including common misspellings), addressed, or asked something, and **ignores** human-to-human banter. Messages containing media (images/voice memos) always skip the classifier and get a response.

## File Structure

```
src/
├── index.ts              # Express app, both webhook endpoints, batching/typing/send-pacing, main flow
├── claude/
│   ├── client.ts         # Claude API integration, tools, system prompt, group classifier
│   └── index.ts          # Barrel re-export
├── deepseek/
│   └── client.ts         # Deepseek ("Maria") integration, tools, persona prompt, group classifier
├── linq/
│   ├── client.ts         # Linq Blue API functions
│   └── index.ts          # Barrel re-export
├── webhook/
│   ├── handler.ts        # Webhook processing, sender filtering, typing events
│   ├── types.ts          # TypeScript types + helpers for webhook events
│   └── index.ts          # Barrel re-export
└── state/
    ├── conversation.ts   # DynamoDB storage (conversations + user profiles) w/ in-memory fallback
    └── index.ts          # Barrel re-export
```

## DynamoDB Schema

A single table stores both conversations and user profiles, keyed by `pk`.

### Conversations (`CHAT#<chatId>`)
Stores message history per chat (last 20 messages). TTL: 1 hour.

```json
{
  "pk": "CHAT#<chat-uuid>",
  "messages": [
    { "role": "user", "content": "hey", "handle": "+1234567890" },
    { "role": "assistant", "content": "hey! whats up?" }
  ],
  "lastActive": 1737676147,
  "ttl": 1737679747
}
```

### User Profiles (`USER#<handle>`)
Stores persistent info about people. No TTL - kept forever.

```json
{
  "pk": "USER#+1234567890",
  "handle": "+1234567890",
  "name": "John",
  "facts": ["Loves hiking", "Works in tech"],
  "firstSeen": 1737676147,
  "lastSeen": 1737679747
}
```

## Linq Blue API Endpoints Used

| Endpoint | Purpose |
|----------|---------|
| `GET /chats/{chatId}` | Get chat info (group detection, participants) |
| `PUT /chats/{chatId}` | Update chat (rename group, set icon) |
| `POST /chats/{chatId}/messages` | Send a message (text, media, effect, reply) |
| `POST /chats/{chatId}/read` | Mark chat as read |
| `POST /chats/{chatId}/typing` | Start typing indicator |
| `DELETE /chats/{chatId}/typing` | Stop typing indicator |
| `POST /chats/{chatId}/share_contact_card` | Share the bot's contact card |
| `DELETE /chats/{chatId}/participants/{handle}` | Remove a participant from a group chat |
| `POST /messages/{messageId}/reactions` | Add a reaction to a message |

## Webhook Events Handled

| Event | Description |
|-------|-------------|
| `message.received` | Incoming message from a user |
| `chat.typing_indicator.started` | User started typing (pauses outgoing sends) |
| `chat.typing_indicator.stopped` | User stopped typing (resumes after a quiet window) |

## HTTP Endpoints

| Endpoint | Purpose |
|----------|---------|
| `POST /webhook` | Linq Blue webhook receiver for the **Claude** agent |
| `POST /webhook/deepseek` | Linq Blue webhook receiver for the **Maria** agent |
| `GET /health` | Health check |

## Deployment

### Docker

```bash
# Build
docker build -t linq-blue-agent .

# Run
docker run -p 3000:3000 --env-file .env linq-blue-agent
```

A `Procfile` (`web: npm run start`) is included for Heroku-style platforms.

## Models Used

| Purpose | Model |
|---------|-------|
| Claude responses | `claude-sonnet-4-20250514` |
| Claude group-chat filtering / effect captions | `claude-haiku-4-5` |
| Maria responses & group-chat filtering | `deepseek-chat` (temperature 1.2) |
| Voice memo transcription | OpenAI `whisper-1` |
| Image generation | OpenAI `dall-e-3` |

## API Documentation

Full API documentation and OpenAPI spec available at: **https://apidocs.linqapp.com**

## License

MIT
