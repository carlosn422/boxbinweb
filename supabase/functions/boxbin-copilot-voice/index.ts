import { authenticate, COPILOT_TOKEN_COSTS, DEFAULT_COPILOT_ENTITLEMENTS, failure, inventory, json, plan, rpc, type Context, type CopilotEntitlements } from '../_shared/copilot-server.ts';
import { CopilotError, DEFAULT_ASSISTANT_NAME, detectLanguage, prepareInput, record, text, type CopilotLanguage } from '../_shared/copilot-contract.ts';
import { LiveTurnTools, liveSetup, openResumePayload, sealResume } from '../_shared/copilot-live.ts';

const VOICE_BILLING_BLOCK_SECONDS = 30;

// Only audio/control frames cross this relay. Model config, tools and tool results
// are always constructed by the authenticated server, never supplied by the client.
export async function handler(req: Request): Promise<Response> {
  const startedAt = Date.now();
  try {
    if (req.method !== 'GET' || req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'WebSocket requerido.' }, 426);
    const protocols = (req.headers.get('sec-websocket-protocol') || '').split(',').map(s => s.trim());
    const queryJwt = new URL(req.url).searchParams.get('jwt');
    const bearer = protocols.find(p => p.startsWith('bearer.'))?.slice(7) || queryJwt || undefined;
    if (!protocols.includes('boxbin-live-v1') || !bearer || bearer.length > 8000 || !/^[a-zA-Z0-9_.-]+$/.test(bearer)) throw new CopilotError('COPILOT_UNAUTHORIZED', 401);
    const ctx = await authenticate(new Request(req.url, { headers: { Authorization: `Bearer ${bearer}` } }));
    const authenticatedAt = Date.now();
    const limits = await plan(ctx);
    const planReadyAt = Date.now();
    const key = Deno.env.get('GEMINI_API_KEY');
    if (!key) throw new CopilotError('COPILOT_CONFIGURATION', 503);
    // Explicitly negotiate the application subprotocol requested by the
    // browser. A client that supplies protocols but receives none can reject
    // an otherwise valid HTTP 101 response as a failed WebSocket handshake.
    const { socket, response } = Deno.upgradeWebSocket(req, { protocol: 'boxbin-live-v1' });
    // Keep the Edge worker alive for the entire WebSocket lifecycle. Without
    // an unresolved waitUntil promise, Supabase may retire the isolate after
    // returning the upgrade response and the browser sees a generic connect
    // failure before Gemini Live can finish its setup handshake.
    const socketClosed = new Promise<void>(resolve => {
      socket.addEventListener('close', () => resolve(), { once: true });
    });
    const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil?: (promise: Promise<unknown>) => void } }).EdgeRuntime;
    edgeRuntime?.waitUntil?.(socketClosed);
    attachSession(socket, ctx, key, Math.max(20000, 130000 - (Date.now() - startedAt)), limits?.copilot, {
      authenticationMs: authenticatedAt - startedAt,
      planMs: planReadyAt - authenticatedAt
    });
    return response;
  } catch (error) { return failure(error); }
}

export function attachSession(socket: WebSocket, ctx: Context, key: string, duration = 130000, entitlements: CopilotEntitlements = DEFAULT_COPILOT_ENTITLEMENTS, preflightTiming?: { authenticationMs: number; planMs: number }) {
  const sessionStartedAt = Date.now();
  let providerStartedAt = 0;
  let providerConnectedAt = 0, contextReadyAt = 0, setupSentAt = 0;
  let language: CopilotLanguage = 'en';
  const localized = (en: string, es: string) => language === 'es' ? es : en;
  let provider: WebSocket | undefined;
  let started = false, ready = false, closed = false, rotating = false;
  let scope: string | null = null, initial: any, checkpoint: string | null = null;
  const assistantName = DEFAULT_ASSISTANT_NAME;
  let lastInput = Date.now(), lastPcm = Date.now(), audioCredit = 64000;
  let queue = Promise.resolve(), queuedBytes = 0, turns = 0;
  let callId: string = crypto.randomUUID();
  let elapsedSeconds = 0;
  let initialBlockCharged = false;
  let greetOnReady = false, greeted = false;
  // Like MoodPals: when call credit runs out, BoxBin wraps up, says goodbye, and the app shows the paywall.
  // Also like MoodPals: after 5 s with nobody talking, BoxBin says a short goodbye and hangs up.
  let byeNext = false;
  let goodbyeCode = '', creditGoodbye = false, creditEnded = false, goodbyeAudioAt = 0, quietSince = Date.now(), audioStartedAt = 0;
  const creditSecondsLeft = (u: any) => u ? Number(u.remaining || 0) + Math.floor(Number(u.tokenBalance || 0) / COPILOT_TOKEN_COSTS.voiceBlock30s) * VOICE_BILLING_BLOCK_SECONDS : Infinity;
  const greet = () => {
    if (greeted || !ready || !turn || turns || turn.input || turn.output || turn.audio) return;
    greeted = true;
    quietSince = Date.now();
    // Greeting turns are not user queries: the client shows only the reply and the turn limit skips them.
    turn.id = `greet-${turn.id}`;
    lastInput = Date.now();
    upstream({ clientContent: { turns: [{ role: 'user', parts: [{ text: localized('(Call-started note: the ringtone just ended. Greet me first.)', '(Nota de inicio de llamada: el tono acaba de terminar. Salúdame primero.)') }] }], turnComplete: true } });
  };
  let latestUsage: any = null;
  let setupTimer: ReturnType<typeof setTimeout> | undefined;
  let billingTicker: ReturnType<typeof setInterval> | undefined;
  let turn: ReturnType<typeof newTurn> | undefined;
  const cancelled = new Set<string>();
  const pending = new Set<string>();
  const jobs = new Map<string, AbortController>();
  function newTurn() {
    return {
      id: crypto.randomUUID(),
      input: '',
      output: '',
      audio: 0,
      lastInputAt: null as number | null,
      responseTimeMs: undefined as number | undefined,
      tools: new LiveTurnTools(ctx, scope, initial),
      abort: new AbortController()
    };
  }
  const send = (data: unknown) => {
    if (closed || socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 1000000) { close(); return; }
    socket.send(JSON.stringify(data));
  };
  const upstream = (data: unknown) => {
    if (!closed && provider?.readyState === WebSocket.OPEN) {
      if (provider.bufferedAmount > 256000) throw new CopilotError('COPILOT_UNAVAILABLE', 503);
      provider.send(JSON.stringify(data));
    }
  };
  function close() {
    if (closed) return;
    closed = true; ready = false;
    clearTimeout(idle); clearTimeout(rotation); clearTimeout(deadline); clearTimeout(setupTimer); clearInterval(silence); clearInterval(idleWatch); clearInterval(billingTicker);
    turn?.abort.abort(); for (const job of jobs.values()) job.abort();
    provider?.close(); socket.close(1000);
  }
  async function fail(error: unknown) {
    if (closed) return;
    const detail = await failure(error).json();
    send({ type: 'error', code: detail.code, message: detail.error, ...(typeof detail.requiredTokens === 'number' ? { requiredTokens: detail.requiredTokens } : {}) });
    close();
  }
  async function chargeVoiceBlock(blockIndex: number) {
    const usage = await rpc(ctx.db, 'copilot_consume_allowance', {
      p_actor: ctx.actor,
      p_kind: 'voice_seconds',
      p_amount: VOICE_BILLING_BLOCK_SECONDS,
      p_monthly_limit: entitlements.monthlyVoiceSeconds,
      p_token_cost: COPILOT_TOKEN_COSTS.voiceBlock30s,
      p_receipt: `copilot:voice:${callId}:block:${blockIndex}`
    });
    latestUsage = usage || null;
    return usage;
  }
  function endForCredit() {
    if (closed || creditEnded) return;
    creditEnded = true;
    send(goodbyeCode
      ? { type: 'ended', code: goodbyeCode, message: localized('We used all our call time.', 'Usamos todo nuestro tiempo de llamada.') }
      : { type: 'ended', message: localized('Call ended.', 'Llamada finalizada.') });
    close();
  }
  // Farewell turns are not user queries: the client shows only the reply, the turn limit skips them, and the call ends once they play.
  function markBye() {
    if (turn && !turn.input && !turn.output && !turn.audio && !pending.size) turn.id = `bye-${turn.id}`;
    else byeNext = true;
  }
  function sayGoodbye(note: string) {
    if (closed || creditGoodbye) return;
    creditGoodbye = true;
    clearInterval(billingTicker);
    lastInput = Date.now();
    markBye();
    upstream({ realtimeInput: { text: note } });
    setTimeout(endForCredit, 15000);
  }
  const idleWatch = setInterval(() => {
    if (!ready || closed || creditGoodbye || !greeted || turn?.input || turn?.output || turn?.audio || pending.size) return;
    if (Date.now() - quietSince > 5000) sayGoodbye(localized('(Note: nobody has said anything for a few seconds. In a few friendly words, say goodbye. Do not ask a question or call any tools.)', '(Nota: nadie ha dicho nada en unos segundos. En pocas palabras amables, despídete. No hagas preguntas ni uses herramientas.)'));
  }, 500);
  function sayCreditGoodbye() {
    if (closed || creditGoodbye) return;
    goodbyeCode = 'COPILOT_VOICE_CREDIT';
    creditGoodbye = true;
    clearInterval(billingTicker);
    const at = Date.now();
    const waitForQuiet = setInterval(() => {
      if (closed) { clearInterval(waitForQuiet); return; }
      if (turn?.input || turn?.output || turn?.audio || pending.size) { if (Date.now() - at < 8000) return; }
      clearInterval(waitForQuiet);
      lastInput = Date.now();
      markBye();
      upstream({ realtimeInput: { text: localized('(Note: the call time is used up now. In one or two short sentences, kindly tell me, say I can get more time on screen, and say goodbye. Do not call any tools.)', '(Nota: se acabó el tiempo de llamada. En una o dos frases cortas, dímelo con amabilidad, menciona que puedo conseguir más tiempo en pantalla y despídete. No uses herramientas.)') } });
      setTimeout(endForCredit, 15000);
    }, 400);
  }
  function watchCredit(usage: any) {
    if (closed || creditGoodbye || creditSecondsLeft(usage) >= VOICE_BILLING_BLOCK_SECONDS) return;
    upstream({ clientContent: { turns: [{ role: 'user', parts: [{ text: localized('(Note: call time is almost up. Start wrapping up.)', '(Nota: el tiempo de llamada casi se acaba. Empieza a cerrar.)') }] }], turnComplete: false } });
    setTimeout(sayCreditGoodbye, (VOICE_BILLING_BLOCK_SECONDS - 6) * 1000);
  }
  function startBillingTicker() {
    clearInterval(billingTicker);
    billingTicker = setInterval(() => {
      if (!ready || closed || creditGoodbye) return;
      elapsedSeconds += VOICE_BILLING_BLOCK_SECONDS;
      if (elapsedSeconds >= entitlements.maxCallSeconds) {
        send({
          type: 'ended',
          code: 'COPILOT_CALL_TIME_LIMIT',
          message: localized(
            `This call reached the ${Math.round(entitlements.maxCallSeconds / 60)}-minute session limit. You can start another call.`,
            `Esta llamada alcanzó el límite de ${Math.round(entitlements.maxCallSeconds / 60)} minutos por sesión. Puedes iniciar otra llamada.`
          )
        });
        close();
        return;
      }
      const blockIndex = Math.floor(elapsedSeconds / VOICE_BILLING_BLOCK_SECONDS);
      void chargeVoiceBlock(blockIndex).then(usage => {
        if (!closed && usage) {
          send({ type: 'usage', usage, elapsedSeconds, maxCallSeconds: entitlements.maxCallSeconds });
          watchCredit(usage);
        }
      }).catch(error => {
        const code = (error as { code?: string })?.code;
        if (code === 'COPILOT_INSUFFICIENT_TOKENS' || code === 'COPILOT_QUOTA') sayCreditGoodbye();
        else void fail(error);
      });
    }, VOICE_BILLING_BLOCK_SECONDS * 1000);
  }
  function complete(interrupted = false) {
    if (!turn) return;
    const previous = turn;
    previous.abort.abort();
    for (const job of jobs.values()) job.abort(); jobs.clear(); pending.clear(); cancelled.clear();
    if (previous.input || previous.output || previous.audio) {
      if (!/^(greet|bye)-/.test(previous.id)) turns++;
      // Quiet starts once this reply has finished playing on the phone (24 kHz 16-bit PCM = 48 bytes per ms).
      quietSince = Math.max(Date.now(), audioStartedAt + previous.audio / 48);
      if (previous.id.startsWith('bye-') && previous.audio && !creditEnded) {
        // End once the goodbye has played on the phone (24 kHz 16-bit PCM = 48 bytes per ms).
        setTimeout(endForCredit, Math.max(800, goodbyeAudioAt + previous.audio / 48 + 800 - Date.now()));
      }
      send({
        type: 'turn_complete', id: previous.id, input: previous.input, interrupted, answer: {
          reply: previous.output || (interrupted ? localized('Response interrupted.', 'Respuesta interrumpida.') : localized('Voice response transcript unavailable.', 'Respuesta de voz sin transcripción disponible.')),
          ...(previous.responseTimeMs === undefined ? {} : { responseTimeMs: previous.responseTimeMs, responseTimeKind: 'voice' }),
          suggestedActions: [], suggestedQuestions: [], actionProposal: interrupted ? null : previous.tools.proposal,
          sources: previous.tools.sources, searchSuggestions: previous.tools.searchSuggestions, isValuation: !!previous.tools.sources.length,
          assistantName
        }
      });
    }
    turn = newTurn();
    if (byeNext) { byeNext = false; turn.id = `bye-${turn.id}`; }
    if (turns >= 20) { send({ type: 'ended', message: localized('This voice session ended. Start another call or open a new chat.', 'Terminó esta sesión de voz. Puedes iniciar otra llamada o abrir un chat nuevo.') }); close(); }
  }
  function rotate(force = false) {
    rotating = true;
    if (!ready || closed) return;
    // A farewell is already ending this call; reconnecting would drop its hangup and paywall code.
    if (creditGoodbye) { if (force) endForCredit(); return; }
    if (!force && (turn?.input || turn?.output || turn?.audio || pending.size)) return;
    if (force) { send({ type: 'interrupted' }); complete(true); checkpoint = null; }
    send({ type: 'reconnect', resumeToken: checkpoint });
    close();
  }
  const idle = setTimeout(() => { send({ type: 'error', message: localized('The call did not start.', 'No se inició la llamada.') }); close(); }, 10000);
  const rotation = setTimeout(() => rotate(), duration - 20000);
  const deadline = setTimeout(() => { if (ready) rotate(true); else void fail(new CopilotError('COPILOT_UNAVAILABLE', 503)); }, duration);
  const silence = setInterval(() => { if (ready && Date.now() - lastInput > 90000) { send({ type: 'ended', message: localized('Call ended due to inactivity.', 'Llamada finalizada por inactividad.') }); close(); } }, 10000);
  socket.binaryType = 'arraybuffer';
  socket.onclose = socket.onerror = close;
  socket.onmessage = async event => {
    try {
      if (closed) return;
      if (event.data instanceof ArrayBuffer) {
        if (!ready || !provider || !turn) return;
        const bytes = new Uint8Array(event.data);
        if (!bytes.length || bytes.length > 6400 || bytes.length % 2) throw new CopilotError('COPILOT_INVALID');
        const now = Date.now(); audioCredit = Math.min(64000, audioCredit + (now - lastPcm) * 35); lastPcm = now;
        audioCredit -= bytes.length;
        if (audioCredit < 0) throw new CopilotError('COPILOT_AUDIO_RATE', 429);
        upstream({ realtimeInput: { audio: { data: btoa(String.fromCharCode(...bytes)), mimeType: 'audio/pcm;rate=16000' } } });
        return;
      }
      if (typeof event.data !== 'string' || event.data.length > 180000) throw new CopilotError('COPILOT_INVALID');
      const data = record(JSON.parse(event.data));
      if (data.type === 'stop') { close(); return; }
      if (data.type === 'mute' && ready) { upstream({ realtimeInput: { audioStreamEnd: true } }); return; }
      if (data.type === 'greet') { greet(); return; }
      if (data.type === 'text') {
        if (!ready || !turn) throw new CopilotError('COPILOT_UNAVAILABLE', 503);
        const message = text(data.text, 6000, true);
        language = detectLanguage(message, language);
        turn.lastInputAt = Date.now();
        turn.input += (turn.input ? ' ' : '') + message;
        lastInput = Date.now();
        send({ type: 'transcript', id: turn.id, input: turn.input, output: turn.output });
        upstream({ clientContent: { turns: [{ role: 'user', parts: [{ text: message }] }], turnComplete: true } });
        return;
      }
      if (started || data.type !== 'start') throw new CopilotError('COPILOT_INVALID');
      started = true; clearTimeout(idle);
      const input = prepareInput({ query: 'Voice conversation', language: data.language, binId: data.binId, chatHistory: data.chatHistory });
      scope = input.binId; language = input.language;
      let setup: ReturnType<typeof liveSetup> | undefined;
      const sendSetup = () => {
        if (closed || !setup || setupSentAt || provider?.readyState !== WebSocket.OPEN) return;
        setupSentAt = Date.now();
        upstream({ setup });
      };
      const connectProvider = () => {
        if (closed) return;
        providerStartedAt = Date.now();
        provider = new WebSocket('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' + encodeURIComponent(key));
        provider.binaryType = 'arraybuffer';
        provider.onopen = () => {
          if (closed) { provider?.close(); return; }
          providerConnectedAt = Date.now();
          sendSetup();
        };
        provider.onerror = () => void fail(new CopilotError('COPILOT_UNAVAILABLE', 503));
        provider.onclose = () => { if (!closed) void fail(new CopilotError('COPILOT_UNAVAILABLE', 503)); };
        provider.onmessage = event => {
          if (closed) return;
          try {
            const raw = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data);
            if (raw.length > 2000000 || queuedBytes + raw.length > 4000000) throw new CopilotError('COPILOT_UNAVAILABLE', 503);
            const value = JSON.parse(raw);
            // Cancel read-only work immediately, without waiting behind database IO.
            for (const id of value.toolCallCancellation?.ids || []) { cancelled.add(id); jobs.get(id)?.abort(); }
            if (value.serverContent?.interrupted) { turn?.abort.abort(); for (const job of jobs.values()) job.abort(); }
            queuedBytes += raw.length;
            queue = queue.then(() => receive(value)).catch(fail).finally(() => { queuedBytes -= raw.length; });
          } catch (error) { void fail(error); }
        };
      };
      const [inv, resumed] = await Promise.all([
        inventory(ctx, scope, '', 0, 200, language),
        data.resumeToken ? openResumePayload(data.resumeToken, ctx, scope, language) : Promise.resolve(undefined),
        // Authentication and plan are already validated. Once rate-limited, open
        // only the transport while loading context; send no setup, inventory or
        // audio until scope/resume validation succeeds. Billing still follows setupComplete.
        rpc(ctx.db, 'copilot_take_quota', { p_actor: ctx.actor, p_kind: 'live_connections', p_limit: 60 }).then(connectProvider)
      ]);
      initial = inv;
      const handle = resumed?.handle;
      if (resumed?.callId) callId = resumed.callId;
      if (typeof resumed?.elapsedSeconds === 'number') elapsedSeconds = resumed.elapsedSeconds;
      if (elapsedSeconds >= entitlements.maxCallSeconds) {
        throw new CopilotError('COPILOT_CALL_TIME_LIMIT', 429);
      }
      initialBlockCharged = Boolean(resumed);
      greetOnReady = data.greet === 'ready' && !resumed;
      if (resumed) greeted = true;
      if (closed) return;
      contextReadyAt = Date.now();
      setup = liveSetup(initial, input.history, handle, language);
      turn = newTurn();
      // Preserve the existing setup budget after context validation, even when
      // the transport was opened earlier during a slow inventory read.
      setupTimer = setTimeout(() => void fail(new CopilotError('COPILOT_UNAVAILABLE', 503)), 15000);
      sendSetup();
    } catch (error) { void fail(error); }
  };
  async function receive(value: any) {
    if (closed) return;
    if (value.error) {
      const quota = value.error.code === 429 || value.error.code === 402 || value.error.status === 'RESOURCE_EXHAUSTED';
      throw new CopilotError(quota ? 'COPILOT_PROVIDER_QUOTA' : 'COPILOT_UNAVAILABLE', quota ? 429 : 503);
    }
    if (!turn) return;
    if (value.setupComplete) {
      clearTimeout(setupTimer);
      const billingStartedAt = Date.now();
      if (!initialBlockCharged) {
        initialBlockCharged = true;
        await chargeVoiceBlock(0);
        if (closed) return;
      }
      ready = true;
      quietSince = Date.now();
      const timing = {
        ...preflightTiming,
        readyMs: Date.now() - sessionStartedAt,
        providerSetupAndBillingMs: Date.now() - providerStartedAt,
        contextReadyMs: contextReadyAt - sessionStartedAt,
        providerConnectMs: providerConnectedAt ? providerConnectedAt - providerStartedAt : 0,
        providerSetupMs: billingStartedAt - setupSentAt,
        initialBillingMs: Date.now() - billingStartedAt
      };
      console.info('Copilot voice timing', timing);
      send({ type: 'ready', assistantName, debugTiming: timing });
      watchCredit(latestUsage);
      if (latestUsage) send({ type: 'usage', usage: latestUsage, elapsedSeconds, maxCallSeconds: entitlements.maxCallSeconds });
      startBillingTicker();
      if (greetOnReady) greet();
    }
    if (value.goAway) rotate();
    const content = value.serverContent;
    if (content?.interrupted) { send({ type: 'interrupted' }); complete(true); }
    if (closed || !turn) return;
    if (content?.inputTranscription?.text || content?.outputTranscription?.text || content?.modelTurn || value.toolCall) {
      checkpoint = null; // A checkpoint is reusable only while idle.
    }
    if (content?.inputTranscription?.text) {
      if (turn.responseTimeMs === undefined) turn.lastInputAt = Date.now();
      turn.input += content.inputTranscription.text;
      language = detectLanguage(turn.input, language);
      lastInput = Date.now();
      const cancelRequest = /\b(?:cancel(?:a|ar)?|termina(?:r)?|finaliza(?:r)?|corta(?:r)?|det[eé]n|ad[ií]os|hasta luego)\b.{0,32}\b(?:la llamada|llamada|conversaci[oó]n|call|conversation)|\b(?:cancel|end|stop|hang up|goodbye)\b.{0,32}\b(?:the call|call|conversation)\b/i.test(turn.input);
      if (cancelRequest) {
        send({ type: 'ended', message: localized('Call cancelled.', 'Llamada cancelada.') });
        close();
        return;
      }
    }
    if (content?.outputTranscription?.text && !content.interrupted) turn.output += content.outputTranscription.text;
    if (turn.input.length > 6000 || turn.output.length > 16000) throw new CopilotError('COPILOT_INVALID');
    if (content?.inputTranscription?.text || content?.outputTranscription?.text) send({ type: 'transcript', id: turn.id, input: turn.input, output: turn.output });
    if (!content?.interrupted) for (const part of content?.modelTurn?.parts || []) {
      if (!part.inlineData?.mimeType?.startsWith('audio/pcm') || !part.inlineData?.data) continue;
      if (turn.responseTimeMs === undefined && turn.lastInputAt !== null) {
        turn.responseTimeMs = Math.max(0, Date.now() - turn.lastInputAt);
        // Server transcript -> first received audio, not device playback latency.
        console.info('Copilot voice response timing', { turnId: turn.id, responseTimeMs: turn.responseTimeMs });
      }
      const raw = atob(part.inlineData.data);
      if (turn.id.startsWith('bye-') && !goodbyeAudioAt) goodbyeAudioAt = Date.now();
      if (!turn.audio) audioStartedAt = Date.now();
      turn.audio += raw.length;
      if (raw.length > 1000000 || turn.audio > 3000000 || socket.bufferedAmount > 1000000) throw new CopilotError('COPILOT_UNAVAILABLE', 503);
      if (socket.readyState === WebSocket.OPEN && !closed) socket.send(Uint8Array.from(raw, c => c.charCodeAt(0)));
    }
    if (value.toolCall) {
      const calls = value.toolCall.functionCalls;
      if (!Array.isArray(calls) || calls.length > 6 || pending.size + calls.length > 6) throw new CopilotError('COPILOT_INVALID');
      const current = turn;
      for (const call of calls) {
        if (typeof call.id !== 'string' || call.id.length > 200 || pending.has(call.id)) throw new CopilotError('COPILOT_INVALID');
        if (cancelled.has(call.id)) continue;
        pending.add(call.id);
        const toolStartedAt = Date.now();
        const job = new AbortController(); jobs.set(call.id, job);
        const signal = AbortSignal.any([current.abort.signal, job.signal, AbortSignal.timeout(30000)]);
        void current.tools.run(call.name, record(call.args), current.input, signal).then(result => {
          if (closed || turn !== current || signal.aborted || cancelled.has(call.id)) return;
          if (call.name === 'end_call' && result?.status === 'call_end_requested') {
            send({ type: 'ended', message: localized('Call cancelled.', 'Llamada cancelada.') });
            close();
            return;
          }
          upstream({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { result } }] } });
        }).catch(() => {
          if (closed || turn !== current || current.abort.signal.aborted || job.signal.aborted || cancelled.has(call.id)) return;
          upstream({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { error: 'No se pudo validar o consultar. Pide aclaración; no inventes el resultado.' } }] } });
        }).finally(() => {
          console.info('Copilot voice tool timing', { turnId: current.id, tool: call.name, durationMs: Date.now() - toolStartedAt, aborted: signal.aborted });
          if (turn === current) { pending.delete(call.id); jobs.delete(call.id); }
        });
      }
    }
    if (content?.turnComplete && !content.interrupted) complete();
    if (value.sessionResumptionUpdate?.resumable && value.sessionResumptionUpdate.newHandle && !turn?.input && !turn?.output && !turn?.audio && !pending.size) {
      checkpoint = await sealResume(value.sessionResumptionUpdate.newHandle, ctx, scope, language, { elapsedSeconds, callId });
    }
    if (rotating) rotate();
  }
}
Deno.serve(handler);
