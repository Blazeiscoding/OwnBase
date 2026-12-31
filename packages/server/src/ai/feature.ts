import {
  AI_RECENT_MESSAGES,
  AI_RECENT_MS,
  AI_SUMMARY_CHARS_MAX,
  AI_SUMMARY_MESSAGES_MAX,
  endpoints,
  isRoom,
  type AiOn,
  type AiSettings,
  type AiSource,
  type AiSummary,
  type AiTestResult,
  type ID,
  type Message,
} from "@ownbase/protocol";
import {
  requireChannelAccess,
  requireVisibleMessage,
  type ServerContext,
} from "../core/context.js";
import { HttpError } from "../httpError.js";
import { AI_CALLS_AT_ONCE } from "../limits.js";
import {
  askModel,
  ModelProblem,
  modelHost,
  readModelAddress,
  type ModelConnection,
} from "./client.js";
import { createAiGate } from "./gate.js";
import {
  plainWords,
  summaryTurns,
  TEST_TURNS,
  translationTurns,
  type PromptLine,
} from "./prompts.js";
import { AI_SETTING, type StoredAi } from "./store.js";

/** Where call notes go (K30b): the model that summarises, and the server that transcribes. */
export interface NotesSetup {
  chat: ModelConnection;
  transcription: ModelConnection;
  host: string;
}

/** The longest answer asked of the model: a summary of a few points, or one message translated. */
const SUMMARY_TOKENS = 700;
const TRANSLATION_TOKENS = 1500;
const TEST_TOKENS = 30;
/** How long the settings' test waits: long enough for a local model to load. */
const TEST_TIMEOUT_MS = 60_000;

/**
 * AI with the workspace's own model (K30). Off until an owner or admin gives
 * an OpenAI-compatible address and a model. Each person's summaries and
 * translations are made from what they can read now and shown to them alone;
 * nothing is posted, and the words go to the model only when someone asks.
 * Requests are not logged with their words.
 */
export function registerAi(ctx: ServerContext) {
  const { opts, store, settings, gateway, route, limiter, lifecycle } = ctx;

  const stored = (): StoredAi => settings.value(AI_SETTING);

  /** On with somewhere to send words. An isolated copy calls nothing outside. */
  const live = (ai: StoredAi) => !opts.isolated && ai.enabled && !!ai.address && !!ai.model;

  /** What everyone signed in is told: which features are on, never the address or key. */
  const onFrom = (ai: StoredAi): AiOn | null => {
    const notes = notesOn(ai);
    return live(ai) && (ai.summaries || ai.translation || notes)
      ? { summaries: ai.summaries, translation: ai.translation, notes }
      : null;
  };

  /** Call notes (K30b): AI on, with a transcription address and model. */
  const notesOn = (ai: StoredAi): boolean =>
    live(ai) && !!ai.transcriptionAddress && !!ai.transcriptionModel;

  const view = (ai: StoredAi): AiSettings => ({
    enabled: ai.enabled,
    address: ai.address,
    model: ai.model,
    keySaved: !!ai.key,
    summaries: ai.summaries,
    translation: ai.translation,
    transcriptionAddress: ai.transcriptionAddress,
    transcriptionModel: ai.transcriptionModel,
  });

  /**
   * Whether two addresses are the same server: scheme, host and port. The
   * kept key goes only to the server it was given for, so changing the
   * address cannot send it somewhere else.
   */
  const sameServer = (a: string | null, b: string | null): boolean => {
    const readA = a ? readModelAddress(a) : null;
    const readB = b ? readModelAddress(b) : null;
    return (
      !!readA &&
      !!readB &&
      "url" in readA &&
      "url" in readB &&
      readA.url.origin === readB.url.origin
    );
  };

  const connectionOf = (ai: StoredAi): ModelConnection => ({
    address: ai.address!,
    model: ai.model,
    key: ai.key,
  });

  /** The workspace's model, refused in words when the feature asked for is off. */
  const requireFeature = (feature: "summaries" | "translation"): ModelConnection => {
    const ai = stored();
    if (!live(ai)) throw new HttpError(404, "ai_off", "AI is turned off in this workspace.");
    if (!ai[feature])
      throw new HttpError(
        404,
        "ai_off",
        feature === "summaries"
          ? "Summaries are turned off in this workspace."
          : "Translation is turned off in this workspace.",
      );
    return connectionOf(ai);
  };

  /**
   * Spends one of the person's requests: 20, then two a minute. A model may
   * run on a laptop, and each request can keep it busy for a while.
   */
  const spend = (userId: ID) => {
    if (!limiter) return;
    const { ok, retryAfterMs } = limiter.take("ai", userId);
    if (ok) return;
    const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    throw new HttpError(
      429,
      "too_many_requests",
      `You have asked the workspace's AI for a lot in the last few minutes. Try again in ${seconds < 60 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minutes`}.`,
      seconds,
    );
  };

  /** A few requests with the model at once; the rest wait briefly, then are refused. */
  const gate = createAiGate(AI_CALLS_AT_ONCE);

  const ask = async (
    userId: ID,
    connection: ModelConnection,
    turns: Parameters<typeof askModel>[1],
    maxTokens: number,
  ) => {
    try {
      return await gate.run(userId, lifecycle.signal, () =>
        askModel(connection, turns, {
          maxTokens,
          signal: lifecycle.signal,
          allowPrivate: !opts.refusePrivateAddresses,
        }),
      );
    } catch (err) {
      if (!(err instanceof ModelProblem)) throw err;
      // The problem names the model's host, never what was asked.
      ctx.log.warn({ problem: err.message }, "a request to the workspace's model failed");
      throw new HttpError(502, "ai_failed", err.message);
    }
  };

  route(endpoints.aiSettings, async ({ reply }) => {
    reply.header("cache-control", "no-store");
    return { settings: view(stored()) };
  });

  route(endpoints.setAiSettings, async ({ user: me, body }) => {
    const before = stored();
    let address = before.address;
    if (body.address !== undefined) {
      address = body.address || null;
      const read = address ? readModelAddress(address) : null;
      if (read && "problem" in read) throw new HttpError(400, "ai_setup_incomplete", read.problem);
    }
    const keyChanged = body.key !== undefined;
    const key = body.key === undefined ? before.key : body.key || null;
    if (!keyChanged && key && address && !sameServer(address, before.address))
      throw new HttpError(
        400,
        "ai_setup_incomplete",
        `The saved key is for ${before.address ? modelHost(before.address) : "another server"}. Enter the key for ${modelHost(address)}, or remove the saved key.`,
      );
    if (body.enabled && !address)
      throw new HttpError(
        400,
        "ai_setup_incomplete",
        "Enter the address of the model's server first, such as http://localhost:11434/v1.",
      );
    if (body.enabled && !body.model)
      throw new HttpError(400, "ai_setup_incomplete", "Enter the model's name first.");
    let transcriptionAddress = before.transcriptionAddress;
    if (body.transcriptionAddress !== undefined) {
      transcriptionAddress = body.transcriptionAddress || null;
      const read = transcriptionAddress ? readModelAddress(transcriptionAddress) : null;
      if (read && "problem" in read)
        throw new HttpError(400, "ai_setup_incomplete", `For call notes: ${read.problem}`);
    }
    const transcriptionModel = body.transcriptionModel ?? before.transcriptionModel;
    if (body.enabled && transcriptionAddress && !transcriptionModel)
      throw new HttpError(
        400,
        "ai_setup_incomplete",
        "Enter the name of the transcription model for call notes, such as gpt-transcribe.",
      );
    const next: StoredAi = {
      enabled: body.enabled,
      address,
      model: body.model,
      key,
      summaries: body.summaries,
      translation: body.translation,
      transcriptionAddress,
      transcriptionModel,
    };
    store.transaction(() => {
      settings.write(AI_SETTING, next);
      store.audit.record({
        actorId: me.id,
        action: "workspace.ai_changed",
        targetType: "workspace",
        targetId: null,
        // Never the key itself: only whether it changed.
        details: {
          enabled: next.enabled,
          host: next.address ? modelHost(next.address) : null,
          model: next.model,
          summaries: next.summaries,
          translation: next.translation,
          notesHost: next.transcriptionAddress ? modelHost(next.transcriptionAddress) : null,
          keyChanged,
        },
      });
    });
    const nowOn = onFrom(next);
    if (JSON.stringify(onFrom(before)) !== JSON.stringify(nowOn))
      gateway.tellEveryone({ type: "workspace.ai", ai: nowOn });
    return { settings: view(next) };
  });

  route(endpoints.testAiSettings, async ({ user: me, body }): Promise<AiTestResult> => {
    spend(me.id);
    if (opts.isolated)
      return {
        ok: false,
        problem: "This copy of the workspace does not contact anything outside it.",
      };
    const read = readModelAddress(body.address);
    if ("problem" in read) return { ok: false, problem: read.problem };
    const kept = stored();
    // The kept key only for the server it was given for.
    const savedKey = !body.key && !!kept.key && sameServer(body.address, kept.address);
    const key = body.key || (savedKey ? kept.key : null);
    store.audit.record({
      actorId: me.id,
      action: "workspace.ai_tested",
      targetType: "workspace",
      targetId: null,
      // Never the key itself: only whether the saved one went.
      details: { host: modelHost(body.address), model: body.model, savedKey },
    });
    try {
      const reply = await askModel({ address: body.address, model: body.model, key }, TEST_TURNS, {
        maxTokens: TEST_TOKENS,
        signal: lifecycle.signal,
        timeoutMs: TEST_TIMEOUT_MS,
        allowPrivate: !opts.refusePrivateAddresses,
      });
      return { ok: true, reply: reply.slice(0, 200) };
    } catch (err) {
      if (err instanceof ModelProblem) return { ok: false, problem: err.message };
      throw err;
    }
  });

  const names = {
    user: (id: string) => store.people.get(id)?.displayName ?? null,
    channel: (id: string) => store.channels.get(id)?.name ?? null,
  };

  route(endpoints.summarise, async ({ req, user: me, body }): Promise<AiSummary> => {
    const connection = requireFeature("summaries");
    // Only what the asker can read now: a conversation they left is refused.
    const channel = requireChannelAccess(store, body.channelId, me);
    let root: Message | null = null;
    if (body.threadRootId) {
      root = store.messages.get(body.threadRootId);
      if (!root || root.channelId !== channel.id || root.threadRootId)
        throw new HttpError(404, "thread_not_found");
    }
    spend(me.id);
    const recent = !root && body.afterSeq === undefined;
    const limit = recent ? AI_RECENT_MESSAGES : AI_SUMMARY_MESSAGES_MAX;
    // One more than fits, to know whether older ones were left out.
    const found = store.messages.forSummary({
      channelId: channel.id,
      readerId: me.id,
      threadRootId: root?.id,
      afterSeq: body.afterSeq,
      since: recent ? Date.now() - AI_RECENT_MS : undefined,
      limit: limit + 1,
    });
    let cut = found.length > limit;
    const newestFirst = found.slice(0, root ? limit - 1 : limit);
    // The question a thread answers, unless it is by someone the asker blocked.
    if (root && !store.people.blockedIds(me.id).includes(root.userId)) newestFirst.push(root);
    const kept: Message[] = [];
    let chars = 0;
    for (const message of newestFirst) {
      const size = message.text.length + message.files.length * 40 + 40;
      if (kept.length > 0 && chars + size > AI_SUMMARY_CHARS_MAX) {
        cut = true;
        break;
      }
      chars += size;
      kept.push(message);
    }
    if (kept.length === 0)
      throw new HttpError(404, "nothing_to_summarise", "There is nothing here to summarise yet.");
    const oldestFirst = kept.reverse();
    const lines: PromptLine[] = oldestFirst.map((message, i) => ({
      n: i + 1,
      author: store.people.get(message.userId)?.displayName ?? "Someone",
      // A long message is cut, not left out, so the newest stay whole.
      text: plainWords(message.text, names).slice(0, AI_SUMMARY_CHARS_MAX),
      files: message.files.map((file) => file.name),
    }));
    const where = isRoom(channel.type) ? `#${channel.name}` : "a direct message";
    const text = await ask(
      me.id,
      connection,
      summaryTurns({ where, thread: !!root, lines, language: body.language }),
      SUMMARY_TOKENS,
    );
    // The model may have taken a while: sign-out or leaving the conversation since is refused.
    requireChannelAccess(store, channel.id, ctx.requireUser(req));
    // Only numbers the model was given become links; anything else it wrote is dropped later.
    const cited = new Set([...text.matchAll(/\[(\d{1,4})\]/g)].map((m) => Number(m[1])));
    const sources: AiSource[] = oldestFirst
      .map((message, i) => ({ message, n: i + 1 }))
      .filter(({ n }) => cited.has(n))
      .map(({ message, n }) => ({
        n,
        messageId: message.id,
        channelId: message.channelId,
        threadRootId: message.threadRootId,
      }));
    return {
      text,
      sources,
      messages: oldestFirst.length,
      people: new Set(oldestFirst.map((m) => m.userId)).size,
      since: oldestFirst[0]!.createdAt,
      cut,
    };
  });

  route(endpoints.translate, async ({ req, user: me, body }) => {
    const connection = requireFeature("translation");
    const message = requireVisibleMessage(store, body.messageId, me);
    if (!message.text.trim())
      throw new HttpError(404, "message_not_found", "That message has no words to translate.");
    spend(me.id);
    const text = await ask(
      me.id,
      connection,
      translationTurns(message.text, body.language),
      TRANSLATION_TOKENS,
    );
    requireVisibleMessage(store, message.id, ctx.requireUser(req));
    return { messageId: message.id, language: body.language, text };
  });

  return {
    snapshot: () => ({ ai: onFrom(stored()) }),
    /**
     * Where call notes go (K30b), or null while they are off: the chat model
     * for the summary, and the transcription server. The key goes to the
     * transcription server only when it is the chat model's own host.
     */
    notesSetup: (): NotesSetup | null => {
      const ai = stored();
      if (!notesOn(ai)) return null;
      const chat = connectionOf(ai);
      const host = modelHost(ai.transcriptionAddress!);
      return {
        chat,
        transcription: {
          address: ai.transcriptionAddress!,
          model: ai.transcriptionModel,
          key: host === modelHost(chat.address) ? chat.key : null,
        },
        host,
      };
    },
  };
}
