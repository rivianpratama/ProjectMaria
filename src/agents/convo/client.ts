import { randomUUID } from 'node:crypto';
import { callLLM } from '../../llm/callLLM.js';
import { transcribeAudio } from '../../llm/transcribe.js';
import { loadContext } from '../loadContext.js';
import {
  REACTION_TOOL, EFFECT_TOOL, REMEMBER_USER_TOOL, DELEGATE_TO_OPS_TOOL,
  REQUEST_GMAIL_ACCESS_TOOL, DISCONNECT_GMAIL_TOOL, RENAME_CHAT_TOOL, REMOVE_MEMBER_TOOL, SET_PREFERENCE_TOOL,
  SCHEDULE_AUTOMATION_TOOL, LIST_AUTOMATIONS_TOOL, CANCEL_AUTOMATION_TOOL, UPDATE_DIRECTIVES_TOOL,
} from './tools.js';
import { createConsentLink } from '../../oauth/google.js';
import { createAutomation, listAutomations, cancelAutomation } from '../../db/repositories/automations.js';
import { isValidCron } from '../../pipeline/cron.js';
import { disconnectGmail } from '../../pipeline/gmailWatch.js';
import { getGmailToken } from '../../db/repositories/tokens.js';
import {
  getPreference, setPreference, ensureChatId, clearDossier,
  listDirectives, addDirective, updateDirective, removeDirective,
} from '../../db/repositories/memory.js';
import { validateDirective } from '../../memory/preferences.js';
import { buildContextBlock, updateDossier, PENDING_CLARIFICATION_TTL_MS } from '../../memory/dossier.js';
import { getActiveOps, isDuplicateDelegation, type ActiveOps } from '../../state/opsCoordination.js';
import {
  getConversation, addMessage, clearConversation, getUserProfile, setUserName,
  addUserFact, clearUserProfile, UserProfile, StoredMessage,
} from '../../state/conversation.js';
import { redactInternalTools } from '../guardrails.js';
import { stripReplyTag } from '../../state/replyThreading.js';
import type { LlmMessage, LlmContentBlock, LlmToolDef } from '../../llm/types.js';
import type { OpsTask, TaskKind, PendingClarification } from '../types.js';

export type StandardReactionType = 'love' | 'like' | 'dislike' | 'laugh' | 'emphasize' | 'question';
export type ReactionType = StandardReactionType | 'custom';
export type MessageEffect = { type: 'screen' | 'bubble'; name: string };
export type MessageService = 'iMessage' | 'SMS' | 'RCS';
export type Reaction = { type: StandardReactionType } | { type: 'custom'; emoji: string };

export interface ChatContext {
  isGroupChat: boolean;
  participantNames: string[];
  chatName: string | null;
  incomingEffect?: { type: 'screen' | 'bubble'; name: string };
  senderHandle?: string;
  senderProfile?: UserProfile | null;
  service?: MessageService;
  incomingMessageId?: string;  // the inbound message id, so a delegated follow-up can thread back to it
  repliedToText?: string;      // if the user tapped reply on an earlier Maria bubble, the text of that bubble
  // On a burst (2+ text messages this turn), the numbered messages so the model can tag each bubble
  // [[re:N]] with the one it answers. Undefined for a single message (no per-bubble tagging).
  burstManifest?: { text: string; handle: string }[];
}

export interface ImageInput { url: string; mimeType: string }
export interface AudioInput { url: string; mimeType: string }

export interface ChatResponse {
  text: string | null;
  reaction: Reaction | null;
  effect: MessageEffect | null;
  renameChat: string | null;
  rememberedUser: { name?: string; fact?: string; isForSender?: boolean } | null;
  generatedImage: { url: string; prompt: string } | null;
  groupChatIcon: { prompt: string } | null;
  removeMember: string | null;
  delegatedTask: OpsTask | null;
  gmailConsentUrl: string | null;
}

function emptyExtras() {
  return {
    reaction: null, effect: null, renameChat: null, rememberedUser: null,
    generatedImage: null, groupChatIcon: null, removeMember: null,
    delegatedTask: null, gmailConsentUrl: null,
  };
}

// True last-resort fallback — fires only if the model delegated without writing any text.
// The model is expected to generate its own contextual holding text every time (per Context.md).
// This is a safety net, not a menu.
function holdingTextFor(kind: TaskKind): string {
  const fallback: Partial<Record<TaskKind, string>> = {
    dealmachine: 'checking property records, one sec',
    contract_intel: 'finding that contract, one sec',
    pipeline_view: 'pulling your pipeline, one sec',
    party_map: "checking who's on the deal, one sec",
    contact_enrich: 'looking that up, one sec',
    email_draft: 'drafting that now',
    client_history: 'pulling their history, one sec',
    vision_escalation: 'taking a closer look at that photo',
  };
  return fallback[kind] ?? 'on it, give me a sec';
}

// Default timezone for scheduling until per-agent tz is stored (mirrors the runner).
const DEFAULT_TZ = 'America/Chicago';

function formatWhen(iso: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

// Persist an automation the agent asked for. Returns a `confirmation` (used as a
// fallback only if the model wrote no text of its own) or an `error` note to append.
type ScheduleResult = { confirmation?: string; error?: string };
async function handleScheduleAutomation(input: Record<string, unknown>, handle: string, chatId: string): Promise<ScheduleResult> {
  const instruction = String(input.instruction ?? '').trim();
  if (!instruction) return {};
  const timezone = (input.timezone as string) || DEFAULT_TZ;
  const title = input.title ? String(input.title) : null;
  const needsOps = input.needs_ops === true;
  const opsKind = input.ops_kind ? String(input.ops_kind) : null;
  const snag = "ran into a snag setting that reminder\n---\nmind trying again?";
  try {
    let created;
    let confirmation: string;
    if (input.schedule_kind === 'cron') {
      const cron = String(input.cron ?? '');
      if (!cron || !isValidCron(cron, timezone)) {
        return { error: "hmm, couldn't lock in that repeat schedule\n---\nmind telling me the timing again?" };
      }
      created = await createAutomation({ agentHandle: handle, chatId, source: 'convo', title, instruction, scheduleKind: 'cron', cron, timezone, needsOps, opsKind, respectQuietHours: false });
      confirmation = "all set 👍\n---\ni'll keep reminding you on that schedule";
    } else {
      const ts = Date.parse(String(input.fire_at ?? ''));
      if (Number.isNaN(ts)) return { error: "i didn't catch when you want that\n---\nwhat time should i remind you?" };
      if (ts <= Date.now()) return { error: "that time's already passed\n---\nwant me to set it for later instead?" };
      created = await createAutomation({ agentHandle: handle, chatId, source: 'convo', title, instruction, scheduleKind: 'once', nextRunAt: new Date(ts).toISOString(), timezone, needsOps, opsKind, respectQuietHours: false });
      confirmation = `all set 👍\n---\ni'll remind you ${formatWhen(new Date(ts).toISOString(), timezone).toLowerCase()}`;
    }
    // null = the write failed (e.g. Supabase error); surface that, don't falsely confirm.
    return created ? { confirmation } : { error: snag };
  } catch (err) {
    console.error('[convo] schedule_automation failed', err);
    return { error: snag };
  }
}

// Render the agent's active automations as --- bubbles (data Convo can't author itself).
async function renderAutomationsList(handle: string): Promise<string> {
  const items = await listAutomations(handle);
  if (!items.length) return "you don't have any reminders set up right now";
  return items.slice(0, 10).map((a, i) => {
    const label = a.title || a.instruction.slice(0, 60);
    const when = a.scheduleKind === 'cron' ? `repeats (${a.cron})` : `on ${formatWhen(a.nextRunAt, a.timezone)}`;
    return `${i + 1}. ${label} — ${when}`;
  }).join('\n---\n');
}

// Cancel by fuzzy match on title/instruction. Returns null on a clean cancel
// (Convo's confirmation stands) or a note to append when 0 / many / failed.
async function handleCancelAutomation(match: string, handle: string): Promise<string | null> {
  const m = match.trim().toLowerCase();
  const items = await listAutomations(handle);
  if (!items.length) return "you don't have any reminders set up to cancel";
  const matches = m
    ? items.filter(a => (a.title || '').toLowerCase().includes(m) || a.instruction.toLowerCase().includes(m))
    : items;
  if (matches.length === 0) return "couldn't find a reminder matching that\n---\nwant me to list what you've got?";
  if (matches.length > 1) return "you've got a few that match\n---\nwant me to list them so you can pick?";
  const ok = await cancelAutomation(matches[0].id, handle);
  return ok ? null : "hmm, couldn't cancel that one, try again?";
}

// Save/change/remove a free-form user preference ("directive"). Returns null on a clean
// success (Convo's own confirmation stands) or a short note to append when it can't be done.
// Validation is the write-time guard from the charter's data-vs-instructions boundary.
async function handleUpdateDirectives(input: Record<string, unknown>, handle: string): Promise<string | null> {
  const op = String(input.op ?? '').toLowerCase();
  const text = String(input.text ?? '').trim();
  const match = String(input.match ?? '').trim().toLowerCase();

  if (op === 'add') {
    if (!text) return null;
    const v = await validateDirective(text);
    if (!v.ok) return `i can't make that one a preference, it ${v.reason}\n---\nbut i can tweak how i talk or what i flag, just say the word`;
    await addDirective(handle, text); // dedupes a restated pref silently; Convo's own confirmation stands
    return null;
  }

  const directives = await listDirectives(handle);
  if (!directives.length) return "you haven't set any preferences with me yet";
  const hits = match ? directives.filter(d => d.text.toLowerCase().includes(match)) : directives;
  if (hits.length === 0) return "couldn't find a preference matching that\n---\nwant me to list what you've told me?";
  if (hits.length > 1) return "a few of your preferences match that\n---\nwhich one did you mean?";

  if (op === 'remove') {
    const ok = await removeDirective(handle, hits[0].id);
    return ok ? null : "hmm, couldn't drop that one, try again?";
  }
  if (op === 'update') {
    if (!text) return null;
    const v = await validateDirective(text);
    if (!v.ok) return `i can't change it to that, it ${v.reason}`;
    const ok = await updateDirective(handle, hits[0].id, text);
    return ok ? null : "hmm, couldn't update that one, try again?";
  }
  return null;
}

function renderActiveOps(activeOps: ActiveOps[]): string {
  if (!activeOps.length) return '';
  const items = activeOps.map(o => `"${o.request}"`).join(', ');
  return `\n\n## You're already pulling something for them right now\nYou're mid-research on: ${items}. They haven't heard back yet — it's coming.\nIf their new message is just an ack ("ok"/"thanks"/"cool"/"sounds good") or asks about THAT same thing: do NOT delegate_to_ops again, and do NOT repeat a holding line like "pulling that up". Just reassure them briefly you're still on it. Only delegate if they've clearly asked for something genuinely different.`;
}

function buildSystemPrompt(chatContext: ChatContext | undefined, gmailConnected: boolean, gmailDeclined: boolean, contextBlock: string, activeOps: ActiveOps[] = []): string {
  let prompt = loadContext('convo');

  // Who they are + how to address them (name / "boss" / a saved preference) now lives in the shared
  // user-context block appended below via buildContextBlock. Here we only add the onboarding nudge
  // for when we still don't know their name.
  if (chatContext?.senderHandle && !chatContext.senderProfile?.name) {
    prompt += `\n\n## Getting their name\nYou don't know their name yet. Call them "boss" for now, let their name surface naturally, and save it with remember_user the moment it does.`;
  }

  if (gmailConnected) {
    prompt += `\n\n## Gmail status\nGmail is CONNECTED, you can delegate email/contract tasks too. If they ask to disconnect, unlink, log out, or stop you reading their inbox: FIRST ask them to confirm in one short bubble (e.g. "you sure? i'll lose access to your inbox and stop flagging your emails") and do NOT disconnect yet. Only once they explicitly say yes, call disconnect_gmail with confirmed=true and warmly confirm it's done — reassure them it's reversible (they can reconnect anytime). Don't be pushy or talk them out of it. Never bring up disconnecting on your own.`;
  } else if (gmailDeclined) {
    prompt += `\n\n## Gmail status\nGmail is NOT connected and the user previously DECLINED. Do NOT bring it up on your own. Property/owner/people questions still work via DealMachine. Only if a request genuinely needs THEIR inbox, gently note it's required and offer the link once more, otherwise stay quiet about it. If they ask to disconnect/unlink their gmail, just tell them it isn't connected — nothing to disconnect.`;
  } else {
    prompt += `\n\n## Gmail status\nGmail is NOT connected. It's optional and only unlocks work on their OWN inbox (contracts, threads, party maps of their live deals). Property, owner, value, comps, and people lookups already work without it via DealMachine, so don't push Gmail as a setup step. Offer it (request_gmail_access) only when a request actually needs their inbox. If they decline, call set_preference key="gmail_declined" value=true and don't ask again. If they ask to disconnect/unlink their gmail, just tell them it isn't connected — nothing to disconnect.`;
  }

  // Durable memory + recent/active-deal context (the user's profile injected each turn).
  if (contextBlock) prompt += `\n\n${contextBlock}`;

  // Synchronous, in-memory "research is running right now" awareness (NOT from durable prefs —
  // that path loses the read-after-write race against a fast follow-up). Stops the redundant
  // re-delegation + repeated holding line when the user acks mid-research.
  prompt += renderActiveOps(activeOps);

  if (chatContext?.isGroupChat) {
    const participants = chatContext.participantNames.join(', ');
    const chatName = chatContext.chatName ? `"${chatContext.chatName}"` : 'an unnamed group';
    prompt += `\n\n## Group chat\nYou're in ${chatName} with: ${participants}. Address people by name; keep replies tight.`;
  }

  if (chatContext?.incomingEffect) {
    prompt += `\n\n## Incoming effect\nThe user sent a ${chatContext.incomingEffect.type} effect "${chatContext.incomingEffect.name}". Acknowledge if relevant.`;
  }

  if (chatContext?.repliedToText) {
    const snippet = chatContext.repliedToText.length > 200 ? `${chatContext.repliedToText.slice(0, 200)}…` : chatContext.repliedToText;
    prompt += `\n\n## They tapped reply on a SPECIFIC earlier bubble of yours\nThey tapped reply on THIS exact bubble you sent: "${snippet}"\nThat bubble is the subject of their reply, even if it isn't your latest line. Answer about THAT, not whatever you said most recently. Make it clear which message you're addressing so they're never confused about it: if their reply alone is ambiguous, lightly name the subject in a few words (e.g. "on the option period -- yeah..."), don't quote the whole bubble back. Never answer a different bubble than the one they tapped.`;
  }

  // Burst: hand the model the numbered incoming messages so it can quote the SPECIFIC one it's picking
  // up with a [[re:N]] tag — sparingly, only where a quote clarifies which message it's answering (see
  // "Which incoming message each bubble answers" in Context.md). Injected only on a real burst.
  if (chatContext?.burstManifest && chatContext.burstManifest.length > 1) {
    const isGroup = chatContext.isGroupChat;
    const lines = chatContext.burstManifest
      .map((m, i) => `[msg ${i + 1}] ${isGroup && m.handle ? `${m.handle}: ` : ''}${m.text}`)
      .join('\n');
    prompt += `\n\n## They sent several texts this turn — quote the ones that need it\nHere are their ${chatContext.burstManifest.length} messages, numbered:\n${lines}\n\nTo natively quote one of these, start a bubble with a \`[[re:N]]\` tag, where N is that message's number. The app turns the tag into a quote of that message sitting above your bubble. The tag is stripped before sending — never shown to them, never counts toward your word limit. Quote SPARINGLY, like a person does: tag the bubble that picks up a specific message (especially when you switch between their questions, or when a bubble alone would be ambiguous about which one it answers), then leave the follow-up bubbles about it untagged. Don't tag every bubble — that's unnatural. If nothing's ambiguous, you can quote nothing at all. Never write the reference in words ("you asked about X") — the quote does that. Always lead the bubble with the thing itself.`;
  }

  if (chatContext?.service) {
    prompt += `\n\n## Platform\nThis conversation is over ${chatContext.service}.`;
    if (chatContext.service === 'SMS') prompt += ' Plain SMS, no reactions or effects, keep it simple.';
    else if (chatContext.service === 'RCS') prompt += ' RCS, reactions and typing work, no screen effects.';
  }

  // Current time — so schedule_automation can turn "tomorrow 9am" / "in 30 min"
  // into an absolute fire_at, and pick the right timezone for recurring crons.
  const now = new Date();
  const localTime = new Intl.DateTimeFormat('en-US', {
    timeZone: DEFAULT_TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(now);
  prompt += `\n\n## Current time\nRight now it's ${now.toISOString()} (UTC), which is ${localTime} in ${DEFAULT_TZ}.`;
  prompt += `\nThe user's timezone is ${DEFAULT_TZ}. For a one-time reminder, compute fire_at as an absolute ISO 8601 instant from this. For a recurring one, give a 5-field cron and use ${DEFAULT_TZ} unless they say otherwise.`;

  return prompt;
}

function formatHistory(messages: StoredMessage[], isGroupChat: boolean): LlmMessage[] {
  return messages.map(msg => ({
    role: msg.role,
    content: isGroupChat && msg.role === 'user' && msg.handle ? `[${msg.handle}]: ${msg.content}` : msg.content,
  }));
}

export async function chat(
  chatId: string,
  userMessage: string,
  images: ImageInput[] = [],
  audio: AudioInput[] = [],
  chatContext?: ChatContext,
): Promise<ChatResponse> {
  const cmd = userMessage.toLowerCase().trim();

  if (cmd === '/help') {
    return { text: "commands:\n/clear - reset our conversation\n/forget me - erase what i know about you\n/help - this message", ...emptyExtras() };
  }
  if (cmd === '/clear') {
    await clearConversation(chatId);
    return { text: "all cleared, fresh start 🧹", ...emptyExtras() };
  }
  if (cmd === '/forget me' || cmd === '/forgetme') {
    if (chatContext?.senderHandle) {
      await Promise.all([clearUserProfile(chatContext.senderHandle), clearDossier(chatContext.senderHandle)]);
      return { text: "done, forgot everything i had on you 👋", ...emptyExtras() };
    }
    return { text: "couldnt figure out who you are to forget", ...emptyExtras() };
  }

  const history = await getConversation(chatId);
  const handle = chatContext?.senderHandle;
  if (handle) void ensureChatId(handle, chatId); // so the sweeper/poller can reach them
  const [gmailConnected, gmailDeclined, contextBlock] = handle
    ? await Promise.all([
        getGmailToken(handle).then(Boolean),
        getPreference<boolean>(handle, 'gmail_declined').then(v => v === true),
        buildContextBlock(handle),
      ])
    : [false, false, ''];

  // Transcribe audio (in parallel) and fold into the text.
  const transcriptionResults = await Promise.all(audio.map(a => transcribeAudio(a.url, a.mimeType)));
  const transcriptions = transcriptionResults.filter((t): t is string => Boolean(t));
  const transcriptionFailed = transcriptionResults.some(t => !t);

  let textToSend = userMessage.trim();
  if (transcriptions.length) {
    const t = transcriptions.join('\n');
    textToSend = textToSend ? `[Voice memo transcript: "${t}"]\n\n${textToSend}` : `[Voice memo transcript: "${t}"]\n\nRespond naturally.`;
  } else if (audio.length && transcriptionFailed) {
    textToSend = textToSend || "[A voice memo came in but transcription failed. Ask them to retype it.]";
  } else if (!textToSend && images.length) {
    textToSend = "what's in this photo? (real-estate read if relevant)";
  }

  if (textToSend) await addMessage(chatId, 'user', textToSend, chatContext?.senderHandle);

  // Build the current user message content (images + text).
  const content: LlmContentBlock[] = [];
  for (const img of images) content.push({ type: 'image', url: img.url, mimeType: img.mimeType });
  if (textToSend) content.push({ type: 'text', text: textToSend });

  const tools: LlmToolDef[] = [
    REACTION_TOOL, EFFECT_TOOL, REMEMBER_USER_TOOL, DELEGATE_TO_OPS_TOOL, REQUEST_GMAIL_ACCESS_TOOL, SET_PREFERENCE_TOOL,
    SCHEDULE_AUTOMATION_TOOL, LIST_AUTOMATIONS_TOOL, CANCEL_AUTOMATION_TOOL, UPDATE_DIRECTIVES_TOOL,
  ];
  if (chatContext?.isGroupChat) tools.push(RENAME_CHAT_TOOL, REMOVE_MEMBER_TOOL);
  if (gmailConnected) tools.push(DISCONNECT_GMAIL_TOOL);

  const messages: LlmMessage[] = [
    ...formatHistory(history, chatContext?.isGroupChat ?? false),
    { role: 'user', content: content.length ? content : (textToSend || '...') },
  ];

  // Synchronous read of what Ops is working on for this chat RIGHT NOW (in-memory, race-free).
  const activeOps = getActiveOps(chatId);

  try {
    const res = await callLLM({
      role: 'convo',
      system: buildSystemPrompt(chatContext, gmailConnected, gmailDeclined, contextBlock, activeOps),
      tools,
      messages,
      trace: { chatId, handle, label: 'convo' },
    });

    const textParts: string[] = res.text ? [res.text] : [];
    let reaction: Reaction | null = null;
    let effect: MessageEffect | null = null;
    let renameChat: string | null = null;
    let rememberedUser: ChatResponse['rememberedUser'] = null;
    let removeMember: string | null = null;
    let delegatedTask: OpsTask | null = null;
    let gmailConsentUrl: string | null = null;
    // True when the model called delegate_to_ops but it was a deterministic duplicate of work
    // already running / just answered, so we skipped building the task. Used as a last-resort
    // fallback so the turn is never silent if the model also wrote no text.
    let suppressedDuplicate = false;
    // Extra bubbles appended after the model's text: an automations list, or a
    // correction note when a schedule/cancel couldn't be carried out.
    const appendParts: string[] = [];
    // A guaranteed confirmation for a successful schedule, used ONLY as a fallback
    // when the model called schedule_automation but wrote no text of its own.
    let scheduleConfirmation: string | null = null;
    // Same idea for disconnect: a guaranteed line so the turn is never silent if the model
    // called disconnect_gmail (or asked to confirm) but wrote no text of its own.
    let disconnectConfirmation: string | null = null;

    for (const call of res.toolCalls) {
      const input = call.input;
      if (call.name === 'send_reaction') {
        if (input.type === 'custom' && input.emoji) reaction = { type: 'custom', emoji: String(input.emoji) };
        else if (input.type !== 'custom') reaction = { type: input.type as StandardReactionType };
      } else if (call.name === 'send_effect') {
        effect = { type: input.effect_type as 'screen' | 'bubble', name: String(input.effect) };
      } else if (call.name === 'rename_group_chat') {
        renameChat = String(input.name);
      } else if (call.name === 'remove_member') {
        removeMember = String(input.handle);
      } else if (call.name === 'remember_user') {
        const targetHandle = (input.handle as string) || chatContext?.senderHandle;
        if (targetHandle) {
          let nameChanged = false, factChanged = false;
          if (input.name) nameChanged = await setUserName(targetHandle, String(input.name));
          if (input.fact) factChanged = await addUserFact(targetHandle, String(input.fact));
          if (nameChanged || factChanged) {
            rememberedUser = {
              name: nameChanged ? String(input.name) : undefined,
              fact: factChanged ? String(input.fact) : undefined,
              isForSender: !input.handle || input.handle === chatContext?.senderHandle,
            };
          }
        }
      } else if (call.name === 'set_preference' && handle) {
        if (input.key) await setPreference(handle, String(input.key), input.value);
      } else if (call.name === 'delegate_to_ops' && chatContext?.senderHandle) {
        // If a recent look came up thin and Maria asked a steering question, this delegation is
        // the refined second look: bump the attempt (so the composer does its soft "couldn't find
        // it" + offer on a second miss, not another re-aim) and fold the original ask into the
        // brief so Ops aims better. Bounded by TTL — worst case a brand-new topic during a pending
        // window gets one extra "couldn't find it" framing, which is still fully in character.
        let attempt = 1;
        let metaPrompt = input.meta_prompt ? String(input.meta_prompt) : undefined;
        const pending = await getPreference<PendingClarification>(chatContext.senderHandle, 'pending_clarification');
        const isRefinement = !!(pending && typeof pending.at === 'number' && Date.now() - pending.at <= PENDING_CLARIFICATION_TTL_MS);
        if (isRefinement) {
          attempt = (pending!.attempt ?? 1) + 1;
          const refine = `(this refines an earlier ask that came back thin: "${pending!.request}". the user has now narrowed it down — combine both and look properly.)`;
          metaPrompt = metaPrompt ? `${refine}\n\n${metaPrompt}` : refine;
        }

        // Deterministic dedup backstop (the user's "don't redo the same thing 3x"). The injected
        // active-ops context is the primary fix (Convo shouldn't re-delegate at all); this guarantees
        // we never actually run Ops twice for the same ask even if the model ignores it. NEVER applied
        // to a two-strike refinement (that re-delegation is deliberate).
        const opsKind = String(input.kind);
        const opsRequest = String(input.request ?? textToSend);
        if (!isRefinement) {
          const dup = isDuplicateDelegation(chatId, opsKind, opsRequest);
          // 'in_flight' = literally running now → never duplicate. 'recent' = just answered → reuse the
          // cached result (only when recent_research actually exists to reuse).
          const reuseCached = dup === 'recent' && !!(await getPreference(chatContext.senderHandle, 'recent_research'));
          if (dup === 'in_flight' || reuseCached) {
            suppressedDuplicate = true;
            console.log(`[convo] suppressing duplicate delegation (${opsKind}) — ${dup === 'in_flight' ? 'already in flight' : 'just answered'}`);
          }
        }
        if (suppressedDuplicate) continue;

        delegatedTask = {
          id: randomUUID(),
          chatId,
          agentHandle: chatContext.senderHandle,
          kind: input.kind as TaskKind,
          request: opsRequest,
          metaPrompt,
          addressHint: input.address ? String(input.address) : undefined,
          dealHint: input.deal_ref ? String(input.deal_ref) : undefined,
          imageUrls: images.length ? images.map(i => i.url) : undefined,
          replyToMessageId: chatContext?.incomingMessageId,
          attempt,
          createdAt: Date.now(),
        };
      } else if (call.name === 'request_gmail_access' && chatContext?.senderHandle) {
        gmailConsentUrl = await createConsentLink(chatContext.senderHandle, chatId, {
          kind: 'reply_in_chat', chatId, agentHandle: chatContext.senderHandle, request: textToSend,
        });
      } else if (call.name === 'disconnect_gmail' && handle) {
        // Confirm-gated: only revoke when the model passes confirmed=true (set after the user
        // explicitly says yes). Either path sets a guaranteed confirmation line so the turn is
        // never silent if the model wrote no text of its own.
        if (input.confirmed === true) {
          const { wasConnected } = await disconnectGmail(handle);
          disconnectConfirmation = wasConnected
            ? "all set, your gmail's unlinked — reconnect whenever you want"
            : "looks like your gmail isn't connected right now";
        } else {
          // First ask: confirm before disconnecting (the model is told to ask, not act, here).
          disconnectConfirmation = "you sure you want me to disconnect your gmail?";
        }
      } else if (call.name === 'schedule_automation' && handle) {
        const r = await handleScheduleAutomation(input, handle, chatId);
        if (r.error) appendParts.push(r.error);
        else if (r.confirmation) scheduleConfirmation = r.confirmation;
      } else if (call.name === 'list_automations' && handle) {
        appendParts.push(await renderAutomationsList(handle));
      } else if (call.name === 'cancel_automation' && handle) {
        const note = await handleCancelAutomation(String(input.match ?? ''), handle);
        if (note) appendParts.push(note);
      } else if (call.name === 'update_directives' && handle) {
        const note = await handleUpdateDirectives(input, handle);
        if (note) appendParts.push(note);
      }
    }

    // Never leave the user hanging when we delegated, scheduled, or generated a consent link.
    let textResponse = textParts.length ? textParts.join('\n') : null;
    if (!textResponse && delegatedTask) textResponse = holdingTextFor(delegatedTask.kind);
    // We suppressed a duplicate delegation; if the model wrote nothing else, reassure rather than
    // go silent (and never emit a fresh holding line — nothing new is actually being pulled).
    if (!textResponse && suppressedDuplicate) textResponse = "still on that, hang tight";
    if (!textResponse && gmailConsentUrl) textResponse = 'tap the link to connect your gmail (read-only) and i can dig in';
    if (!textResponse && scheduleConfirmation) textResponse = scheduleConfirmation;
    if (!textResponse && disconnectConfirmation) textResponse = disconnectConfirmation;
    // Fold in any automations list / schedule-cancel notes as extra bubbles.
    if (appendParts.length) {
      const block = appendParts.join('\n---\n');
      textResponse = textResponse ? `${textResponse}\n---\n${block}` : block;
    }
    // Guardrail: scrub internal tool names (e.g. DealMachine) before this text is recorded to
    // history or returned, so the transcript the model reads next turn stays clean too. The
    // meta-prompt to Ops is a separate field and is intentionally NOT scrubbed.
    if (textResponse) textResponse = redactInternalTools(textResponse);

    // The [[re:N]] routing tags must SURVIVE in the returned text (index.ts maps them to inbound
    // message ids to thread each bubble), but must never pollute what we STORE — history, the holding
    // line the composer continues from, and the dossier — so strip them for those uses only.
    const cleanForRecord = textResponse ? stripReplyTag(textResponse) : textResponse;

    // Hand the composer the exact holding line we're sending, so its follow-up continues straight
    // from it (one seamless thread, not a fresh reply). Tag-free = what the user actually sees.
    if (delegatedTask && cleanForRecord) delegatedTask.holdingText = cleanForRecord;

    if (cleanForRecord) {
      const historyMessage = cleanForRecord.split(/(?:---|[\r\n]+)/).map(m => m.trim()).filter(Boolean).join(' ');
      const holdingAt = await addMessage(chatId, 'assistant', historyMessage);
      // Stamp the holding line's canonical timestamp on the task (single-clock). The composer uses
      // it to find messages the user sends WHILE Ops runs, so the late reply can nod to them.
      if (delegatedTask) delegatedTask.holdingAt = holdingAt;
    } else if (effect) {
      await addMessage(chatId, 'assistant', `[sent ${effect.name} effect]`);
    } else if (reaction) {
      const d = reaction.type === 'custom' ? (reaction as { type: 'custom'; emoji: string }).emoji : reaction.type;
      await addMessage(chatId, 'assistant', `[reacted with ${d}]`);
    }

    // Refresh the durable memory dossier in the background (throttled; never blocks).
    // Reuse the already-loaded history plus this turn's messages instead of re-querying
    // the DB on the hot path (updateDossier only reads the last ~12 messages).
    if (handle) {
      const recent: StoredMessage[] = [...history];
      if (textToSend) recent.push({ role: 'user', content: textToSend, handle });
      if (cleanForRecord) recent.push({ role: 'assistant', content: cleanForRecord });
      void updateDossier(handle, recent);
    }

    return { text: textResponse, reaction, effect, renameChat, rememberedUser, removeMember, delegatedTask, gmailConsentUrl, generatedImage: null, groupChatIcon: null };
  } catch (error) {
    console.error('[convo] API error:', error);
    throw error;
  }
}

export type GroupChatAction = 'respond' | 'react' | 'ignore';

export async function getGroupChatAction(message: string, sender: string, chatId: string): Promise<{ action: GroupChatAction; reaction?: Reaction }> {
  const history = await getConversation(chatId);
  const recent = history.slice(-4).map(m => (m.role === 'assistant' ? `Maria: ${m.content}` : `${m.handle || 'Someone'}: ${m.content}`)).join('\n');
  try {
    const res = await callLLM({
      role: 'classify',
      maxTokens: 20,
      system: `Classify how the real-estate assistant "Maria" should handle a group-chat message. Reply with one of: "respond" (default when addressed/asked/mentioned or unsure), "react:like" / "react:love" / "react:laugh" (brief ack only), or "ignore" (human-to-human, not about Maria).`,
      messages: [{ role: 'user', content: `${recent ? `Recent:\n${recent}\n\n` : ''}New from ${sender}: "${message}"\n\nHow should Maria handle this?` }],
      trace: { chatId, handle: sender, label: 'classify' },
    });
    const answer = (res.text || 'ignore').toLowerCase().trim();
    if (answer.includes('respond')) return { action: 'respond' };
    if (answer.includes('react')) {
      const reaction: Reaction = answer.includes('love') ? { type: 'love' } : answer.includes('laugh') ? { type: 'laugh' } : { type: 'like' };
      return { action: 'react', reaction };
    }
    return { action: 'ignore' };
  } catch (error) {
    console.error('[convo] groupChatAction error:', error);
    return { action: 'ignore' };
  }
}

export async function getTextForEffect(effectName: string): Promise<string> {
  try {
    const res = await callLLM({
      role: 'classify',
      maxTokens: 60,
      messages: [{ role: 'user', content: `Write a very short, warm message (under 10 words) to send with a ${effectName} iMessage effect. Just the message.` }],
      trace: { label: 'classify:effect' },
    });
    return res.text || `${effectName}!`;
  } catch {
    return `${effectName}!`;
  }
}

/** Maria does not generate images; stub keeps the webhook-handler contract type-safe. */
export async function generateImage(_prompt: string): Promise<string | null> {
  return null;
}
