import './copilot-drawer.css';
import { ResponsiveDisclosure } from '@/components/layout/ResponsiveDisclosure';
import { useTranslation } from 'react-i18next';
import { copilotText as ct, copilotLanguage } from '@/lib/copilotI18n';
import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { Box, Coins, Lock, MapPin, Package, Search, PencilLine, FileText, ArrowLeft, ChevronDown, ChevronRight, MessageSquare, ShieldCheck, Check, Phone, PhoneOff, History, Loader2, Mic, MicOff, Paperclip, Plus, Send, Sparkles, Trash2, X, AudioLines } from 'lucide-react';
import { BoxBinAiIcon } from './BoxBinAiIcon';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { CopilotProposalFields } from './CopilotProposalFields';
import { useCopilotViewport } from './useCopilotViewport';
import { toast } from 'sonner';
import { CopilotArtifactEditor } from './CopilotArtifactEditor';
import { SafeMarkdown, SearchSuggestions } from './SafeMarkdown';
import { CopilotVoiceStream, type LiveState } from '@/services/copilotVoiceStream';
import { webWakeWordService } from '@/services/webWakeWordService';
import { voiceService } from '@/services/voiceService';
import { CopilotServiceError, DEFAULT_ASSISTANT_NAME, type ActionProposal, type ChatMessage, type CopilotBillingInfo, type CopilotChatSession, type CopilotQuotaInfo, MAX_CHATS_PER_USER, MAX_FILES_PER_USER, MAX_MESSAGES_PER_CHAT, loadCopilotSessions, welcomeMessage, createCopilotSession, saveSessionMessages, deleteCopilotSession, fetchLiveInventoryContext, streamQueryToBoxBinCopilot, prepareInventoryDocument, executeCreateItem, executeCreateBin, executeMoveItem, executeAssignLocation, executeCreateLocation, executeUpdateItem, executeUpdateBin, executeUpdateLocation } from '@/services/boxbinCopilotService';
const titles = (): Record<string, string> => ({
  update_item: ct('updateItem'),
  update_bin: ct('updateBin'),
  update_location: ct('updateLocation'),
  create_item: ct('registerItem'),
  create_bin: ct('createBin'),
  move_item: ct('moveItem'),
  assign_location: ct('assignLocation'),
  create_location: ct('createLocation'),
  focus_bin_chat: ct('focusBin'),
  generate_inventory_pdf: ct('preparePdf'),
  generate_image: ct('generateImage')
});
const errorText = (e: unknown) => e instanceof Error ? e.message : ct('operationFailed');
function formatCallDuration(totalSeconds: number) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}
function clampLauncherPosition(point: { x: number; y: number }, button: HTMLButtonElement | null) {
  if (!button) return point;
  const styles = getComputedStyle(document.documentElement);
  const inset = (side: string) => parseFloat(styles.getPropertyValue(`--app-safe-${side}`)) || 0;
  const navigation = document.querySelector('.boxbin-mobile-tabs')?.getBoundingClientRect();
  const view = window.visualViewport;
  const top = (view?.offsetTop || 0) + inset('top') + 8;
  const left = (view?.offsetLeft || 0) + inset('left') + 8;
  const bottom = navigation?.height ? navigation.top : (view?.offsetTop || 0) + (view?.height || innerHeight) - inset('bottom');
  const right = (view?.offsetLeft || 0) + (view?.width || innerWidth) - inset('right');
  return {
    x: Math.max(left, Math.min(right - button.offsetWidth - 8, point.x)),
    y: Math.max(top, Math.min(bottom - button.offsetHeight - 8, point.y)),
  };
}
export function BoxBinCopilotDrawer() {
  const { t, i18n } = useTranslation();
  const language = copilotLanguage(i18n.resolvedLanguage || i18n.language);
  const previousLanguage = useRef(language);
  const {
    currentUser
  } = useAuth(),
    location = useLocation(),
    navigate = useNavigate();
  const userId = currentUser?.id || '';
  const [isOpen, setIsOpen] = useState(false),
    [historyOpen, setHistoryOpen] = useState(false),
    [query, setQuery] = useState('');
  const viewport = useCopilotViewport(isOpen);
  const composer = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const [proposalError, setProposalError] = useState<{ id: string; text: string } | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>(() => [welcomeMessage()]),
    [sessions, setSessions] = useState<CopilotChatSession[]>([]),
    [sessionId, setSessionId] = useState<string | null>(null);
  const [binId, setBinId] = useState<string | null>(null),
    [context, setContext] = useState<any>(null),
    [contextError, setContextError] = useState(''),
    [assistantName, setAssistantName] = useState(DEFAULT_ASSISTANT_NAME);
  const [busy, setBusy] = useState(false),
    busyRef = useRef(false),
    [listening, setListening] = useState(false);
  const [liveState, setLiveState] = useState<LiveState>('ended');
  const [voiceMode, setVoiceMode] = useState<'voice' | 'text'>('voice');
  const [liveCaption, setLiveCaption] = useState<{ input: string; output: string; responseTimeMs?: number }>({ input: '', output: '' });
  const [micMuted, setMicMuted] = useState(false);
  const [voiceWarning, setVoiceWarning] = useState('');
  const [callElapsedSeconds, setCallElapsedSeconds] = useState(0);
  const callStartedAtRef = useRef<number | null>(null);
  const voiceStream = useRef<CopilotVoiceStream | null>(null);
  const pendingWakePromptRef = useRef('');
  const standbyContextRef = useRef<{ callId: number; sessionId: string | null } | null>(null);
  const liveMessages = useRef<ChatMessage[]>([]);
  const livePartial = useRef<{ id: string; input: string; output: string } | null>(null);
  const liveSave = useRef<Promise<void>>(Promise.resolve());
  const callActive = liveState !== 'ended';
  const callDurationLabel = formatCallDuration(callElapsedSeconds);
  const finishVoiceTurnRef = useRef<(() => void) | null>(null);
  const cancelVoice = () => {
    const finish = finishVoiceTurnRef.current;
    finishVoiceTurnRef.current = null;
    finish?.();
    livePartial.current = null;
    callEpoch.current++;
    standbyContextRef.current = null;
    pendingWakePromptRef.current = '';
    webWakeWordService.stop();
    voiceStream.current?.stop();
    voiceStream.current = null;
    callStartedAtRef.current = null;
    setCallElapsedSeconds(0);
    setLiveState('ended');
    setMicMuted(false);
    setVoiceMode('voice');
    setLiveCaption({ input: '', output: '' });
  };
  useEffect(() => {
    if (!callActive) {
      callStartedAtRef.current = null;
      setCallElapsedSeconds(0);
      return;
    }
    if ((liveState === 'listening' || liveState === 'responding') && callStartedAtRef.current === null) {
      callStartedAtRef.current = Date.now();
      setCallElapsedSeconds(0);
    }
    if (callStartedAtRef.current === null) return;
    const syncElapsed = () => {
      if (callStartedAtRef.current !== null) {
        setCallElapsedSeconds(Math.floor((Date.now() - callStartedAtRef.current) / 1000));
      }
    };
    syncElapsed();
    const timer = window.setInterval(syncElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [callActive, liveState]);
  const [attached, setAttached] = useState<ChatMessage['attachedFile']>(),
    [artifact, setArtifact] = useState<{
      msgId: string;
      proposal: ActionProposal;
    } | null>(null);
  const [position, setPosition] = useState<{
    x: number;
    y: number;
  } | null>(null),
    drag = useRef<{
      x: number;
      y: number;
      left: number;
      top: number;
      moved: boolean;
    } | null>(null);
  useEffect(() => {
    const keepLauncherVisible = () => setPosition(point => point ? clampLauncherPosition(point, launcher.current) : point);
    keepLauncherVisible();
    window.addEventListener('resize', keepLauncherVisible);
    window.visualViewport?.addEventListener('resize', keepLauncherVisible);
    return () => {
      window.removeEventListener('resize', keepLauncherVisible);
      window.visualViewport?.removeEventListener('resize', keepLauncherVisible);
    };
  }, [isOpen]);
  const [filesCount, setFilesCount] = useState(0),
    [savingError, setSavingError] = useState(''),
    [billingCta, setBillingCta] = useState<{ code: string; requiredTokens?: number } | null>(null);
  const bottom = useRef<HTMLDivElement>(null),
    messagesContainer = useRef<HTMLDivElement>(null),
    fileInput = useRef<HTMLInputElement>(null),
    identity = useRef(userId),
    epoch = useRef(0),
    callEpoch = useRef(0),
    contextRequest = useRef(0);
  identity.current = userId;
  const quota: CopilotQuotaInfo | undefined = context?.copilotQuota;
  const maxChats = quota?.limits.maxChats ?? MAX_CHATS_PER_USER;
  const baseMaxMessagesPerChat = quota?.limits.maxMessagesPerChat ?? MAX_MESSAGES_PER_CHAT;
  const maxMessagesPerChat = quota && quota.tokenBalance >= quota.tokenCosts.chat ? Math.max(baseMaxMessagesPerChat, 50) : baseMaxMessagesPerChat;
  const renewalDateLabel = quota?.periodEnd
    ? new Intl.DateTimeFormat(language === 'es' ? 'es-MX' : 'en-US', { dateStyle: 'medium' }).format(new Date(quota.periodEnd))
    : '';
  const isChatDeleteLocked = (chat: CopilotChatSession) => {
    if (!quota?.periodStart || !chat.createdAt) return false;
    const createdMs = new Date(chat.createdAt).getTime();
    const startMs = new Date(quota.periodStart).getTime();
    return Number.isFinite(createdMs) && Number.isFinite(startMs) && createdMs >= startMs;
  };
  const locked = busy || !!artifact || callActive;
  const limitReached = messages.filter(m => !m.id.startsWith('welcome-')).length >= maxMessagesPerChat;
  const applyBillingUpdate = useCallback((billing?: CopilotBillingInfo) => {
    if (!billing) return;
    setContext((prev: any) => {
      if (!prev?.copilotQuota) return prev;
      const usageKey = billing.kind === 'voice_seconds' ? 'voiceSeconds' : billing.kind;
      return {
        ...prev,
        copilotQuota: {
          ...prev.copilotQuota,
          tokenBalance: billing.tokenBalance,
          usage: {
            ...prev.copilotQuota.usage,
            [usageKey]: billing.used
          }
        }
      };
    });
    if (billing.source === 'tokens' && billing.tokensSpent > 0) {
      const noticeKey = billing.limit === 0 ? 'tokensUsedPlanNotIncludedNotice' : 'tokensUsedNotice';
      toast.info(ct(noticeKey, { spent: billing.tokensSpent, balance: billing.tokenBalance.toLocaleString() }));
    }
  }, []);
  const voiceProposalMessage = [...messages].reverse().find(message => message.sender === 'copilot' && message.actionProposal && message.actionProposal.status !== 'executed' && message.actionProposal.status !== 'cancelled');
  const voiceProposal = voiceProposalMessage?.actionProposal;
  const lastScrollHeightRef = useRef(0);
  const scrollToBottom = useCallback((smooth = false, isStreamingUpdate = false) => {
    const el = messagesContainer.current;
    if (!el) return;
    if (isStreamingUpdate) {
      // During word-by-word streaming, only pin scrollTop (no competing smooth
      // animations and no scrollIntoView) when content height actually grows.
      if (el.scrollHeight !== lastScrollHeightRef.current) {
        lastScrollHeightRef.current = el.scrollHeight;
        el.scrollTop = el.scrollHeight;
      }
      return;
    }
    lastScrollHeightRef.current = el.scrollHeight;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);
  const refreshSessions = useCallback(async () => {
    const loaded = await loadCopilotSessions(userId);
    if (identity.current === userId) {
      setSessions(loaded);
      setFilesCount(loaded.reduce((n, s) => n + (s.filesCount || 0), 0));
    }
    return loaded;
  }, [userId]);
  const refreshContext = useCallback(async () => {
    const request = ++contextRequest.current;
    try {
      const ctx = await fetchLiveInventoryContext(userId, binId);
      if (identity.current === userId && request === contextRequest.current) {
        setContext(ctx);
        if (typeof ctx?.assistantName === 'string' && ctx.assistantName.trim()) {
          setAssistantName(ctx.assistantName.trim());
        }
        setContextError('');
      }
    } catch (e) {
      if (identity.current === userId && request === contextRequest.current) {
        setContext(null);
        setContextError(errorText(e));
      }
    }
  }, [userId, binId]);
  useEffect(() => {
    let live = true;
    epoch.current++;
    busyRef.current = false;
    setBusy(false);
    setSessions([]);
    setSessionId(null);
    setMessages([welcomeMessage()]);
    setAssistantName(DEFAULT_ASSISTANT_NAME);
    setBinId(null);
    setContext(null);
    setAttached(undefined);
    setArtifact(null);
    setSavingError('');
    setFilesCount(0);
    voiceService.stopListening();
    if (userId) refreshSessions().then(rows => {
      if (!live) return;
      const first = rows[0];
      if (first) {
        setSessionId(first.id);
        setMessages(first.messages);
        setBinId(first.binId || null);
      }
    }).catch(e => {
      if (live) setSavingError(errorText(e));
    });
    return () => {
      live = false;
      epoch.current++;
      webWakeWordService.stop();
      voiceStream.current?.stop();
      voiceService.stopListening();
    };
  }, [userId, refreshSessions]);
  useEffect(() => {
    if (isOpen && userId) void refreshContext();
  }, [isOpen, userId, refreshContext]);
  useEffect(() => {
    if (isOpen && !historyOpen) {
      scrollToBottom(false);
      const r1 = requestAnimationFrame(() => scrollToBottom(false));
      const r2 = requestAnimationFrame(() => requestAnimationFrame(() => scrollToBottom(false)));
      const t1 = setTimeout(() => scrollToBottom(false), 40);
      const t2 = setTimeout(() => scrollToBottom(false), 120);
      const t3 = setTimeout(() => scrollToBottom(false), 260);
      return () => {
        cancelAnimationFrame(r1);
        cancelAnimationFrame(r2);
        clearTimeout(t1);
        clearTimeout(t2);
        clearTimeout(t3);
      };
    }
  }, [isOpen, historyOpen, sessionId, scrollToBottom]);
  useEffect(() => {
    if (isOpen && !historyOpen) {
      const streaming = messages.some(m => m.isStreaming);
      scrollToBottom(!streaming, streaming);
    }
  }, [messages, isOpen, historyOpen, scrollToBottom]);
  useEffect(() => {
    if (!isOpen) {
      voiceService.stopListening();
    }
  }, [isOpen]);
  useEffect(() => {
    return () => {
      webWakeWordService.stop();
      voiceStream.current?.stop();
      voiceService.stopListening();
    };
  }, []);
  useEffect(() => {
    const changed = () => {
      if (isOpen) void refreshContext();
    };
    window.addEventListener('boxbin-inventory-changed', changed);
    return () => window.removeEventListener('boxbin-inventory-changed', changed);
  }, [isOpen, refreshContext]);
  useEffect(() => {
    if (previousLanguage.current === language) return;
    previousLanguage.current = language;
    voiceService.stopListening();
    if (voiceStream.current || webWakeWordService.isActive()) { cancelVoice(); setVoiceWarning(ct('languageChanged')); }
  }, [language]);
  const selectSession = (s: CopilotChatSession) => {
    cancelVoice();
    epoch.current++;
    setSessionId(s.id);
    setMessages(s.messages);
    setBinId(s.binId || null);
    setHistoryOpen(false);
    setAttached(undefined);
    setQuery('');
    setTimeout(() => scrollToBottom(false), 40);
  };
  const newSession = async (focus: string | null = null, name?: string) => {
    if (!userId || busyRef.current || voiceStream.current || artifact) return;
    busyRef.current = true;
    setBusy(true);
    const turn = ++epoch.current;
    try {
      const id = await createCopilotSession(userId, focus ? `📦 ${name || ct('bin')}` : undefined, focus || undefined, maxChats);
      if (turn !== epoch.current) return;
      const rows = await refreshSessions();
      const s = rows.find(x => x.id === id);
      if (s) selectSession(s);
      setSavingError('');
    } catch (e) {
      if (turn === epoch.current) toast.error(errorText(e));
    } finally {
      if (identity.current === userId) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };
  useEffect(() => {
    const open = (event: Event) => {
      if (busyRef.current || voiceStream.current || artifact) {
        toast.info(ct('waitOperation'));
        return;
      }
      const detail = (event as CustomEvent).detail || {};
      const focus = detail.binId ? String(detail.binId) : null;
      setIsOpen(true);
      setHistoryOpen(false);
      const existing = sessions.find(s => (s.binId || null) === focus);
      if (existing) selectSession(existing); else void newSession(focus, detail.binName);
    };
    window.addEventListener('open-bin-copilot', open);
    return () => window.removeEventListener('open-bin-copilot', open);
  });
  const persist = async (list: ChatMessage[], id = sessionId, focus = binId, files = 0) => {
    if (!id) return;
    try {
      await saveSessionMessages(userId, id, list, undefined, files, focus);
      if (identity.current === userId) {
        setSavingError('');
        void refreshSessions().catch(() => { });
      }
    } catch (e) {
      if (identity.current === userId) setSavingError(errorText(e));
    }
  };
  const connectLiveCall = async (callId: number, initialSessionId: string | null) => {
    let id = initialSessionId;
    const isCurrentCall = () => callId === callEpoch.current && identity.current === userId;
    if (!isCurrentCall()) return;
    standbyContextRef.current = null;
    const save = (list: ChatMessage[]) => {
      const chatId = id;
      if (!chatId) return;
      // Sequential snapshots prevent a slower prior turn from overwriting a newer one.
      liveSave.current = liveSave.current.catch(() => { }).then(() => persist(list, chatId, binId));
    };
    const complete = (data: { id: string; input: string; interrupted: boolean; answer: import('@/services/boxbinCopilotService').CopilotResponse }) => {
      if (!isCurrentCall()) return;
      const list: ChatMessage[] = [...liveMessages.current,
      { id: `voice-user-${data.id}`, sender: 'user', text: data.input || ct('voiceNoTranscript'), timestamp: new Date() },
      {
        id: `voice-bot-${data.id}`, sender: 'copilot', text: data.answer.reply + (data.interrupted ? `\n\n[${ct('interrupted')}]` : ''), timestamp: new Date(), isStreaming: false,
        responseTimeMs: data.answer.responseTimeMs, responseTimeKind: data.answer.responseTimeKind,
        actions: data.answer.suggestedActions, suggestedQuestions: data.answer.suggestedQuestions,
        actionProposal: data.interrupted ? undefined : data.answer.actionProposal || undefined,
        sources: data.answer.sources, searchSuggestions: data.answer.searchSuggestions, isValuation: data.answer.isValuation
      }
      ];
      if (typeof data.answer.assistantName === 'string' && data.answer.assistantName.trim()) {
        setAssistantName(data.answer.assistantName.trim());
      }
      setLiveCaption({ input: data.input, output: data.answer.reply, responseTimeMs: data.answer.responseTimeMs });
      livePartial.current = null;
      liveMessages.current = list;
      setMessages(list); save(list);
      if (list.filter(m => !m.id.startsWith('welcome-')).length >= maxMessagesPerChat) {
        voiceStream.current?.stop();
        setVoiceWarning(ct('messageLimit'));
      }
    };
    finishVoiceTurnRef.current = () => {
      if (!isCurrentCall()) return;
      const partial = livePartial.current;
      if (partial && (partial.input || partial.output)) {
        complete({ ...partial, interrupted: Boolean(partial.output), answer: { reply: partial.output || ct('callEnded'), suggestedActions: [], suggestedQuestions: [] } });
      }
    };
    const call = new CopilotVoiceStream({
      history: () => liveMessages.current.slice(-8).map(m => ({ sender: m.sender, text: m.text, actionProposal: m.actionProposal })),
      onState: state => {
        if (!isCurrentCall()) return;
        if (state === 'ended') {
          voiceStream.current = null;
          cancelVoice();
          return;
        }
        if (!isCurrentCall()) return;
        setLiveState(state);
        if (state === 'listening' && pendingWakePromptRef.current) {
          const initialPrompt = pendingWakePromptRef.current;
          pendingWakePromptRef.current = '';
          window.setTimeout(() => {
            if (isCurrentCall()) voiceStream.current?.sendText(initialPrompt);
          }, 120);
        }
      },
      onTranscript: data => {
        if (!isCurrentCall()) return;
        livePartial.current = data;
        setLiveCaption({ input: data.input, output: data.output });
        setMessages([...liveMessages.current,
        ...(data.input ? [{ id: `voice-user-${data.id}`, sender: 'user' as const, text: data.input, timestamp: new Date(), isStreaming: true }] : []),
        { id: `voice-bot-${data.id}`, sender: 'copilot', text: data.output, timestamp: new Date(), isStreaming: true }
        ]);
      },
      onTurn: complete,
      onAssistantName: name => {
        if (identity.current === userId && name.trim()) setAssistantName(name.trim());
      },
      onUsage: ({ usage }) => {
        if (identity.current === userId) applyBillingUpdate(usage);
      },
      onWarning: (message, detail) => {
        if (isCurrentCall()) {
          setVoiceWarning(message);
          if (detail?.code === 'COPILOT_INSUFFICIENT_TOKENS' || detail?.code === 'COPILOT_SUBSCRIPTION') {
            setBillingCta({ code: detail.code, requiredTokens: detail.requiredTokens });
          }
          const lower = message.toLowerCase();
          if (
            lower.includes('finalizada') ||
            lower.includes('cancelada') ||
            lower.includes('terminada') ||
            lower.includes('ended') ||
            lower.includes('closed')
          ) {
            cancelVoice();
          }
        }
      }
    });
    voiceStream.current = call;
    const prepared = call.prepare();
    const connected = call.connect(binId);
    try {
      const created = id
        ? Promise.resolve(id)
        : createCopilotSession(userId, ct('voiceConversation'), binId || undefined, maxChats).then(chatId => {
            id = chatId;
            if (isCurrentCall()) setSessionId(chatId);
            return chatId;
          });
      await Promise.all([created, prepared, connected]);
      if (!isCurrentCall() || voiceStream.current !== call) { call.stop(); return; }
    } catch (error) {
      call.stop();
      if (isCurrentCall()) { setVoiceWarning(errorText(error)); cancelVoice(); }
    }
  };
  const activateFromStandby = () => {
    if (liveState !== 'standby' || !standbyContextRef.current) return;
    const { callId, sessionId: standbySessionId } = standbyContextRef.current;
    webWakeWordService.stop();
    setMicMuted(false);
    setLiveCaption({ input: '', output: '' });
    void connectLiveCall(callId, standbySessionId);
  };
  const startCall = async (options?: { skipWakeWord?: boolean }) => {
    if (!userId || busyRef.current || voiceStream.current || webWakeWordService.isActive() || artifact || attached || limitReached) return;
    voiceService.stopListening();
    setVoiceMode('voice');
    setLiveCaption({ input: '', output: '' });
    callStartedAtRef.current = null;
    pendingWakePromptRef.current = '';
    setCallElapsedSeconds(0);
    setVoiceWarning(''); setBillingCta(null); setMicMuted(false);
    const callId = ++callEpoch.current;
    const initialSessionId = sessionId;
    liveMessages.current = messages;
    livePartial.current = null;

    if (!options?.skipWakeWord && webWakeWordService.isSupported()) {
      standbyContextRef.current = { callId, sessionId: initialSessionId };
      setLiveState('standby');
      let fallbackToDirect = false;
      const started = webWakeWordService.start({
        assistantName,
        language,
        onWake: ({ trailingText }) => {
          if (callId !== callEpoch.current || identity.current !== userId) return;
          pendingWakePromptRef.current = trailingText || '';
          setLiveCaption({ input: '', output: '' });
          void connectLiveCall(callId, initialSessionId);
        },
        onUnavailable: () => {
          if (callId !== callEpoch.current || identity.current !== userId) return;
          fallbackToDirect = true;
        }
      });
      if (!started) {
        if (fallbackToDirect) {
          await connectLiveCall(callId, initialSessionId);
        } else {
          cancelVoice();
        }
      }
      return;
    }

    await connectLiveCall(callId, initialSessionId);
  };
  const sendLiveText = () => {
    const text = query.trim();
    if (!text || !voiceStream.current || liveState === 'ended' || limitReached) return;
    if (!voiceStream.current.sendText(text)) {
      setVoiceWarning(ct('voiceNotReady'));
      return;
    }
    setQuery('');
  };
  const reviewVoiceAction = () => {
    setVoiceMode('text');
  };
  const send = async (textToSend?: string) => {
    const text = (textToSend ?? query).trim();
    if (!text && !attached || !userId || busyRef.current || voiceStream.current || artifact || limitReached) return;
    if (text.length > 6000) {
      toast.error(ct('queryLimit'));
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setBillingCta(null);
    const turn = ++epoch.current;
    voiceService.stopListening();
    const photo = attached;
    setAttached(undefined);
    setQuery('');
    const user: ChatMessage = {
      id: `user-${crypto.randomUUID()}`,
      sender: 'user',
      text: text || ct('analyzePhoto'),
      attachedFile: photo,
      timestamp: new Date()
    };
    const placeholder: ChatMessage = {
      id: `bot-${crypto.randomUUID()}`,
      sender: 'copilot',
      text: '',
      isStreaming: true,
      timestamp: new Date()
    };
    const previous = messages;
    setMessages([...previous, user, placeholder]);
    let id = sessionId;
    try {
      const sessionPromise = id
        ? Promise.resolve(id)
        : createCopilotSession(userId, text.slice(0, 32) || ct('imageQuery'), binId || undefined, maxChats).then(createdId => {
            if (turn === epoch.current) setSessionId(createdId);
            return createdId;
          });
      const history = previous.slice(-8).map(m => ({ sender: m.sender, text: m.text, actionProposal: m.actionProposal }));
      const requestContext = { binId, attachedImageBase64: photo?.base64, attachedImageMime: photo?.type };
      let partial = '';
      const onText = (delta: string) => {
        if (turn !== epoch.current) return;
        partial += delta;
        setMessages([...previous, user, { ...placeholder, text: partial }]);
      };
      const [response, resolvedId] = await Promise.all([
        streamQueryToBoxBinCopilot(user.text, history, requestContext, onText, user.id),
        sessionPromise
      ]);
      id = resolvedId;
      if (turn !== epoch.current) return;
      applyBillingUpdate(response.billing);
      if (typeof response.assistantName === 'string' && response.assistantName.trim()) {
        setAssistantName(response.assistantName.trim());
      }
      const completed: ChatMessage = {
        ...placeholder,
        responseTimeMs: response.responseTimeMs,
        responseTimeKind: response.responseTimeKind,
        text: response.reply,
        isStreaming: false,
        actions: response.suggestedActions,
        suggestedQuestions: response.suggestedQuestions,
        actionProposal: response.actionProposal || undefined,
        isValuation: response.isValuation,
        sources: response.sources,
        searchSuggestions: response.searchSuggestions
      };
      const list = [...previous, user, completed];
      setMessages(list);
      await persist(list, id, binId, photo ? 1 : 0);
    } catch (e) {
      if (turn !== epoch.current) return;
      cancelVoice();
      if (e instanceof CopilotServiceError && (e.code === 'COPILOT_INSUFFICIENT_TOKENS' || e.code === 'COPILOT_SUBSCRIPTION')) {
        setMessages(previous);
        setQuery(text);
        if (photo) setAttached(photo);
        setBillingCta({ code: e.code, requiredTokens: e.requiredTokens });
        return;
      }
      const list = [...previous, user, {
        ...placeholder,
        isStreaming: false,
        text: errorText(e)
      }];
      setMessages(list);
      await persist(list, id, binId, photo ? 1 : 0);
    } finally {
      if (turn === epoch.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };
  const updateProposal = (id: string, patch: Record<string, any>) => setMessages(old => old.map(m => m.id === id && m.actionProposal ? {
    ...m,
    actionProposal: {
      ...m.actionProposal,
      data: {
        ...m.actionProposal.data,
        ...patch
      }
    }
  } : m));
  const completeProposal = async (msgId: string, proposal: ActionProposal, resultMessage: string, status: 'executed' | 'cancelled' = 'executed', focus = binId) => {
    const list = messages.map(m => m.id === msgId ? {
      ...m,
      actionProposal: {
        ...proposal,
        status,
        resultMessage
      }
    } : m);
    setMessages(list);
    await persist(list, sessionId, focus);
  };
  const execute = async (msg: ChatMessage) => {
    setProposalError(null);
    const p = msg.actionProposal;
    if (!p || p.status === 'executed' || p.status === 'cancelled' || busyRef.current || artifact) return;
    busyRef.current = true;
    setBusy(true);
    const turn = ++epoch.current;
    try {
      if (p.type === 'generate_inventory_pdf') {
        const draft = await prepareInventoryDocument(p.data.binId || binId, p.data.title || ct('inventoryTitle'));
        if (turn === epoch.current) setArtifact({
          msgId: msg.id,
          proposal: {
            ...p,
            data: {
              ...p.data,
              documentDraft: draft
            }
          }
        });
        return;
      }
      if (p.type === 'generate_image') {
        setArtifact({
          msgId: msg.id,
          proposal: p
        });
        return;
      }
      if (p.type === 'focus_bin_chat') {
        await fetchLiveInventoryContext(userId, p.data.binId);
        if (turn !== epoch.current) return;
        setBinId(p.data.binId);
        await completeProposal(msg.id, p, ct('focusedChat', { name: p.data.binName }), 'executed', p.data.binId);
        setIsOpen(false);
        navigate(`/bin-details/${p.data.binId}`);
        return;
      }
      const executors = {
        create_item: executeCreateItem,
        create_bin: executeCreateBin,
        move_item: executeMoveItem,
        assign_location: executeAssignLocation,
        update_item: executeUpdateItem,
        update_bin: executeUpdateBin,
        update_location: executeUpdateLocation,
        create_location: executeCreateLocation
      };
      const executor = executors[p.type];
      await executor(userId, p.data, msg.id);
      if (turn !== epoch.current) return;
      await completeProposal(msg.id, p, ct('changeSaved'));
      toast.success(ct('savedToast'));
      await refreshContext();
    } catch (e) {
      if (turn === epoch.current) { setProposalError({ id: msg.id, text: errorText(e) }); toast.error(errorText(e)); }
    } finally {
      if (turn === epoch.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };
  const removeSession = async (id: string) => {
    if (busyRef.current || artifact) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await deleteCopilotSession(userId, id);
      const rows = await refreshSessions();
      if (identity.current !== userId) return;
      if (sessionId === id) {
        if (rows[0]) selectSession(rows[0]); else {
          setSessionId(null);
          setMessages([welcomeMessage()]);
          setBinId(null);
        }
      }
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      if (identity.current === userId) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };
  const pickFile = (file?: File) => {
    if (!file || locked) return;
    if (!quota && filesCount >= MAX_FILES_PER_USER) {
      toast.error(ct('photoLimit'));
      return;
    }
    if (file.size > 5 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      toast.error(ct('photoFormat'));
      return;
    }
    const reader = new FileReader(),
      turn = epoch.current;
    reader.onerror = () => toast.error(ct('imageReadError'));
    reader.onload = () => {
      if (turn !== epoch.current) return;
      const url = String(reader.result);
      setAttached({
        name: file.name,
        type: file.type,
        base64: url.split(',')[1],
        previewUrl: url
      });
    };
    reader.readAsDataURL(file);
  };
  const starter = (key: string) => {
    setQuery(ct(key));
    requestAnimationFrame(() => composer.current?.focus());
  };
  useEffect(() => {
    if (composer.current) { composer.current.style.height = 'auto'; composer.current.style.height = `${Math.min(112, composer.current.scrollHeight)}px`; }
    if (isOpen && !historyOpen) { scrollToBottom(false); }
  }, [query, isOpen, historyOpen, scrollToBottom]);
  const down = (e: PointerEvent<HTMLButtonElement>) => {
    if (!e.isPrimary) return;
    const r = e.currentTarget.getBoundingClientRect();
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      left: r.left,
      top: r.top,
      moved: false
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const x = e.clientX - d.x,
      y = e.clientY - d.y;
    if (Math.abs(x) + Math.abs(y) > 6) d.moved = true;
    if (d.moved) setPosition(clampLauncherPosition({ x: d.left + x, y: d.top + y }, e.currentTarget));
  };
  const up = (e: PointerEvent<HTMLButtonElement>) => {
    e.currentTarget.releasePointerCapture(e.pointerId);
    if (drag.current && !drag.current.moved) setIsOpen(true);
    drag.current = null;
  };
  const starterActions = [
    { icon: Search, label: 'findItems', prompt: 'promptFind' },
    { icon: Box, label: 'createBin', prompt: 'promptCreateBin' },
    { icon: Package, label: 'addItem', prompt: 'promptCreateItem' },
    { icon: MapPin, label: 'createLocation', prompt: 'promptCreateLocation' },
    { icon: PencilLine, label: 'editRecord', prompt: 'promptEdit' },
    { icon: FileText, label: 'inventoryReport', prompt: 'promptReport' },
  ];
  const renderStarter = ({ icon: Icon, label, prompt }: typeof starterActions[number]) => (
    <button key={prompt} type="button" disabled={locked || limitReached} onClick={() => starter(prompt)} className="copilot-starter">
      <Icon aria-hidden="true" /><span>{ct(label)}</span><ChevronRight aria-hidden="true" />
    </button>
  );
  return <>
    {!isOpen && (
      <div
        style={position ? { left: position.x, top: position.y } : undefined}
        className={`boxbin-copilot-float fixed z-40 touch-none ${position ? '' : 'bottom-6 right-6'}`}
      >
        {callActive && (
          <div className={`absolute -top-9 ${position ? 'left-1/2 -translate-x-1/2' : 'right-0'} flex items-center gap-1.5 rounded-full border border-brand-400/40 bg-slate-950/90 px-3 py-1 text-[11px] font-medium text-white shadow-lg backdrop-blur-sm pointer-events-none whitespace-nowrap`}>
            <span className={`size-2 rounded-full ${liveState === 'responding' ? 'bg-brand-400 animate-ping' : 'bg-emerald-400'}`} />
            <span>{ct(liveState === 'connecting' ? 'connecting' : liveState === 'reconnecting' ? 'reconnecting' : liveState === 'responding' ? 'speaking' : micMuted ? 'micMuted' : 'listening')}</span>
            <span className="ml-0.5 border-l border-white/20 pl-1.5 font-mono tabular-nums text-brand-300">{callDurationLabel}</span>
          </div>
        )}
        <button
          ref={launcher}
          aria-label={callActive ? ct('voiceLive') : ct('openCopilot')}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => { drag.current = null; }}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') setIsOpen(true); }}
          className={`boxbin-copilot-launcher relative size-14 rounded-2xl flex items-center justify-center text-white transition-all shadow-xl cursor-pointer ${
            callActive
              ? 'bg-primary shadow-[0_0_30px_rgba(255,196,0,0.35)] ring-4 ring-brand-400/40'
              : 'bg-slate-900 shadow-lg hover:bg-slate-800'
          }`}
        >
          {callActive && (
            <span className="absolute -inset-1 rounded-2xl bg-brand-500 opacity-40 animate-ping pointer-events-none" />
          )}
          {callActive ? (
            micMuted ? (
              <MicOff className="size-6 text-red-800" />
            ) : (
              <AudioLines className="size-6 text-primary-foreground animate-pulse" />
            )
          ) : (
            <BoxBinAiIcon size={36} />
          )}
        </button>
      </div>
    )}

    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogContent showCloseButton={false} style={viewport} onOpenAutoFocus={event => { event.preventDefault(); scrollToBottom(false); if (window.innerWidth >= 640) composer.current?.focus(); }}
        className="copilot-drawer">
        <header className="copilot-header">
          <div className="copilot-header-row">
            <div className="copilot-header-identity">
              <div className="copilot-brand-icon"><BoxBinAiIcon size={32} /></div>
              <div className="min-w-0"><DialogTitle className="truncate text-base font-semibold tracking-tight">{assistantName}</DialogTitle><DialogDescription className="mt-0.5 truncate text-xs text-slate-400">{ct('assistantSubtitle')}</DialogDescription></div>
            </div>
            <div className="copilot-header-actions">
              <Button size="icon" variant="ghost" className="copilot-header-action" aria-label={historyOpen ? ct('returnChat') : ct('history')} title={historyOpen ? ct('returnChat') : ct('history')} disabled={locked} onClick={() => { setHistoryOpen(!historyOpen); void refreshSessions().catch(e => setSavingError(errorText(e))); }}>{historyOpen ? <ArrowLeft className="size-4" /> : <History className="size-4" />}</Button>
              <Button size="icon" variant="ghost" className="copilot-header-action" aria-label={ct('newGlobalChat')} title={ct('newGlobalChat')} disabled={locked} onClick={() => void newSession()}><Plus className="size-5" /></Button>
              <Button size="icon" variant="ghost" className="copilot-header-action" aria-label={ct('close')} title={callActive ? 'Minimizar (llamada activa en segundo plano)' : ct('close')} onClick={() => setIsOpen(false)}>{callActive ? <ChevronDown className="size-5" /> : <X className="size-5" />}</Button>
            </div>
          </div>
          <div aria-label={ct('contextLabel')} className="copilot-context">
            <span className="flex min-w-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5"><Box className="size-3.5 shrink-0 text-brand-200" /><span className="truncate">{binId ? context?.activeBin?.name || ct('selectedBin') : ct('globalInventory')}</span></span>
            {binId ? <button disabled={locked} className="ml-auto min-h-9 shrink-0 text-brand-200 underline-offset-4 hover:underline disabled:opacity-50" onClick={() => void newSession()}>{ct('openGlobalChat')}</button> : context && <span className="ml-auto shrink-0 text-slate-400">{ct('itemsCount', { count: context.inventoryMetrics.totalItems })}</span>}
          </div>
          {quota && quota.subscriptionActive && (
            <div className="copilot-quota-bar">
              <span className="copilot-quota-pill">{ct('quotaBarMsgs', { left: Math.max(0, quota.limits.monthlyMessages - quota.usage.chat), limit: quota.limits.monthlyMessages })}</span>
              <span className="copilot-quota-pill">{ct('quotaBarPhotos', { left: Math.max(0, quota.limits.monthlyUploads - quota.usage.upload), limit: quota.limits.monthlyUploads })}</span>
              <span className="copilot-quota-pill">{ct('quotaBarImages', { left: Math.max(0, quota.limits.monthlyImages - quota.usage.image), limit: quota.limits.monthlyImages })}</span>
              <span className="copilot-quota-pill">{ct('quotaBarVoice', { left: Math.max(0, Math.ceil((quota.limits.monthlyVoiceSeconds - quota.usage.voiceSeconds) / 60)) })}</span>
              <button
                type="button"
                className="copilot-quota-tokens"
                onClick={() => { setIsOpen(false); navigate('/tokensai'); }}
              >
                <Coins className="size-3 shrink-0" />
                <span>{ct('quotaBarTokens', { tokens: quota.tokenBalance.toLocaleString() })}</span>
              </button>
            </div>
          )}
        </header>
        {historyOpen ? <div className="copilot-history min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
          <div className="mb-1 flex items-center gap-2"><MessageSquare className="size-4 text-slate-400" /><h3 className="text-sm font-semibold text-slate-800">{ct('conversations', { count: sessions.length, max: maxChats })}</h3></div>
          <p className="mb-4 text-xs text-slate-500">{renewalDateLabel ? ct('historyDeleteHintRenewal', { date: renewalDateLabel }) : ct('historyDeleteHint')}</p>
          {!sessions.length && <p className="py-12 text-center text-sm text-slate-500">{ct('historyEmpty')}</p>}
          <div className="space-y-2">{sessions.map(s => {
            const deleteLocked = isChatDeleteLocked(s);
            return <div key={s.id} className={`flex min-w-0 items-center gap-1 rounded-2xl border bg-white p-2 ${s.id === sessionId ? 'border-brand-300 ring-2 ring-brand-50' : 'border-slate-200'}`}>
              <button disabled={locked} onClick={() => selectSession(s)} className="min-w-0 flex-1 rounded-xl p-2 text-left"><span className="block truncate text-sm font-medium text-slate-800">{s.title}</span><span className="mt-1 block text-xs text-slate-500">{ct('chatCount', { count: s.messageCount })}</span></button>
              <Button
                aria-label={deleteLocked ? ct('deleteLockedUntil', { date: renewalDateLabel || '—' }) : ct('deleteChat', { title: s.title })}
                title={deleteLocked ? ct('deleteLockedUntil', { date: renewalDateLabel || '—' }) : ct('deleteChat', { title: s.title })}
                size="icon"
                variant="ghost"
                className={`size-11 shrink-0 rounded-xl ${deleteLocked ? 'text-slate-300 cursor-not-allowed' : 'text-slate-400 hover:text-red-600'}`}
                disabled={locked || deleteLocked}
                onClick={() => void removeSession(s.id)}
              >
                {deleteLocked ? <Lock className="size-4" /> : <Trash2 className="size-4" />}
              </Button>
            </div>;
          })}</div>
        </div> : <>
          {callActive && voiceMode === 'voice' ? <section aria-label={ct('voiceMode')} className="copilot-voice">
            <div className="copilot-voice-stage">
              <div className="copilot-voice-top-status">
                <span className={`copilot-voice-state-label ${micMuted ? 'is-muted' : ''}`}>
                  {liveState === 'standby'
                    ? micMuted
                      ? ct('micMuted')
                      : ct('standbyBadge')
                    : liveState === 'responding'
                    ? ct('speaking', { name: assistantName })
                    : ct(liveState === 'connecting' ? 'connecting' : liveState === 'reconnecting' ? 'reconnecting' : micMuted ? 'micMuted' : 'listening')}
                </span>
                <span className="copilot-voice-timer-inline" aria-label={callDurationLabel}>
                  {callDurationLabel}
                </span>
              </div>

              <button
                type="button"
                className={`copilot-voice-orb ${liveState === 'responding' ? 'is-speaking' : ''} ${liveState === 'listening' && !micMuted ? 'is-listening' : ''}`}
                onClick={() => {
                  if (liveState === 'responding') {
                    voiceStream.current?.stopAudio();
                  } else if (liveState === 'standby') {
                    activateFromStandby();
                  }
                }}
                aria-label={liveState === 'responding' ? ct('stopAudio') : liveState === 'standby' ? ct('standbyTalkNow') : ct('voiceMode')}
              >
                {liveState === 'connecting' || liveState === 'reconnecting' ? (
                  <Loader2 className="size-10 animate-spin text-[#D99A00]" />
                ) : micMuted ? (
                  <MicOff className="size-11 text-[#9CA3AF]" />
                ) : (
                  <span className="copilot-voice-bars" aria-hidden="true">
                    {[18, 34, 52, 68, 44, 58, 28].map((h, i) => (
                      <span
                        key={i}
                        className="copilot-voice-bar"
                        style={{
                          height: `${liveState === 'responding' ? h : liveState === 'standby' ? Math.round(h * 0.42) : Math.round(h * 0.65)}px`,
                          animationDelay: `${i * 0.11}s`,
                        }}
                      />
                    ))}
                  </span>
                )}
              </button>

              <p className="copilot-voice-tap-hint">
                {liveState === 'responding'
                  ? (language === 'es' ? 'Toca para interrumpir' : 'Tap to jump in')
                  : liveState === 'standby'
                  ? (language === 'es' ? 'Toca para hablar' : 'Tap to talk')
                  : micMuted
                  ? ct('micMuted')
                  : (language === 'es' ? 'Te estoy escuchando...' : 'Listening to you...')}
              </p>

              {(liveCaption.output || liveCaption.input) && (
                <p aria-live="polite" className="copilot-voice-transcript">
                  {liveCaption.output || liveCaption.input}
                </p>
              )}

              {voiceProposal && (
                <div className="copilot-voice-proposal">
                  <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">{ct('voiceActionReady')}</p>
                  <p className="mt-1 text-sm font-semibold text-slate-900">{titles()[voiceProposal.type] || ct('proposal')}</p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">{ct('voiceActionHint')}</p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {voiceProposal.type === 'focus_bin_chat' ? (
                      <Button
                        type="button"
                        className="min-h-10 rounded-xl bg-brand-600 px-4 text-xs font-semibold text-white hover:bg-brand-700 shadow-md flex items-center gap-1.5"
                        onClick={() => {
                          if (voiceProposalMessage) void execute(voiceProposalMessage);
                        }}
                      >
                        <Check className="size-4 shrink-0" />
                        <span>{ct('confirmAction')}{voiceProposal.data.binName ? ` (${voiceProposal.data.binName})` : ''}</span>
                      </Button>
                    ) : (
                      <Button type="button" variant="secondary" className="min-h-10 rounded-xl text-xs" onClick={reviewVoiceAction}>
                        {ct('reviewAction')}
                      </Button>
                    )}
                    {voiceProposal.type === 'focus_bin_chat' && (
                      <Button type="button" variant="ghost" className="min-h-10 rounded-xl text-xs text-slate-600 hover:bg-amber-100" onClick={reviewVoiceAction}>
                        {ct('reviewAction')}
                      </Button>
                    )}
                  </div>
                </div>
              )}

              <button
                type="button"
                className="copilot-voice-chat-pill"
                onClick={() => setVoiceMode('text')}
              >
                <MessageSquare className="size-3.5" />
                <span>{ct('switchToText')}</span>
              </button>
            </div>
          </section> : <div ref={messagesContainer} data-testid="copilot-messages" className="copilot-messages min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
            {binId && <p className="mb-3 flex items-center gap-2 text-xs text-brand-700"><ShieldCheck className="size-3.5 shrink-0" />{ct('binScope')}</p>}
            {contextError && <p role="alert" className="mb-3 rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-800">{contextError}</p>}
            {savingError && <div role="alert" className="mb-3 rounded-xl bg-amber-50 p-3 text-xs text-amber-900">{savingError}<button disabled={locked} className="ml-2 min-h-9 underline" onClick={() => void persist(messages)}>{ct('retrySave')}</button></div>}
            <div className="copilot-thread">{messages.map(msg => msg.id.startsWith('welcome-') ? <article key={msg.id} className="copilot-welcome min-w-0">
              {messages.length === 1 && <>
                <div className="copilot-welcome-icon"><BoxBinAiIcon size={40} /></div>
                <h3>{ct('welcomeTitle')}</h3>
                <p className="copilot-welcome-subtitle">{ct('welcomeShort')}</p>
                <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-xs font-medium text-brand-800">
                  <Mic className="size-3.5 shrink-0" />
                  <span>{ct('heyStartLabel', { name: assistantName })}</span>
                </p>
              </>}
              {messages.length === 1 ? <ResponsiveDisclosure label={t('workspaceDesign.aboutCopilot')} className="copilot-about">
                <div className="text-sm leading-relaxed text-stone-500"><SafeMarkdown text={ct('welcome', { name: assistantName })} /></div>
              </ResponsiveDisclosure> : <details className="copilot-about-inline">
                <summary><Sparkles aria-hidden="true" /><span>{t('workspaceDesign.aboutCopilot')}</span><ChevronDown aria-hidden="true" /></summary>
                <div><SafeMarkdown text={ct('welcome', { name: assistantName })} /></div>
              </details>}
              {messages.length === 1 && <>
                <div className="copilot-starters">{starterActions.slice(0, 2).map(renderStarter)}</div>
                <ResponsiveDisclosure label={t('workspaceDesign.moreActions')} className="copilot-more-actions">
                  <div className="copilot-starters">{starterActions.slice(2).map(renderStarter)}</div>
                </ResponsiveDisclosure>
                <ResponsiveDisclosure label={t('workspaceDesign.suggestions')} className="copilot-suggestions">
                  <div className="flex flex-wrap gap-2">{welcomeMessage().suggestedQuestions?.slice(0, 2).map(q => <button key={q} disabled={locked || limitReached} onClick={() => void send(q)} className="copilot-suggestion">{q}</button>)}</div>
                </ResponsiveDisclosure>
              </>}
            </article> : <article key={msg.id} className={`copilot-turn ${msg.sender === 'user' ? 'copilot-turn-user' : 'copilot-turn-assistant'} ${msg.actionProposal ? 'copilot-turn-proposal' : ''}`}>
              <div className="copilot-message-meta">{msg.sender === 'copilot' && <span className="copilot-message-avatar"><BoxBinAiIcon size={18} withBadge showSparkle={false} /></span>}<span>{msg.sender === 'user' ? ct('you') : assistantName}</span>{msg.sender === 'copilot' && !msg.isStreaming && typeof msg.responseTimeMs === 'number' && Number.isFinite(msg.responseTimeMs) && msg.responseTimeMs >= 0 && <span className="copilot-response-time" title={ct(msg.responseTimeKind === 'voice' ? 'voiceResponseTiming' : 'responseTiming', { seconds: (msg.responseTimeMs / 1000).toFixed(1) })} aria-label={ct(msg.responseTimeKind === 'voice' ? 'voiceResponseTiming' : 'responseTiming', { seconds: (msg.responseTimeMs / 1000).toFixed(1) })}>{msg.responseTimeKind === 'voice' ? `${ct('voiceTimingLabel')} ≈ ` : ''}{(msg.responseTimeMs / 1000).toFixed(1)} s</span>}</div>
              <div className={msg.sender === 'user' ? 'copilot-message-user' : 'copilot-message-assistant'}>
                {msg.attachedFile && <div className="mb-2 break-words text-xs">{msg.attachedFile.previewUrl && <img src={msg.attachedFile.previewUrl} alt={ct('attachedPhoto')} className="mb-1 max-h-32 rounded-xl" />}{msg.attachedFile.name}{!msg.attachedFile.previewUrl && ct('photoNotStored')}</div>}
                {msg.isStreaming && !msg.text ? <div className="flex items-center gap-2 rounded-xl bg-slate-50 p-3 text-sm text-slate-500"><Loader2 className="size-4 shrink-0 animate-spin" />{ct('thinking')}</div> : <SafeMarkdown text={msg.text} />}
              </div>
              {!!msg.sources?.length && <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs"><p className="mb-2 font-semibold text-slate-700">{ct('webSources')}</p>{msg.sources.map((s, i) => <a key={i} href={s.url.startsWith('https://') ? s.url : undefined} target="_blank" rel="noopener noreferrer" className="block truncate py-1 text-brand-700 underline">{s.title}</a>)}<p className="mt-2 text-slate-500">{ct('priceNotice')}</p></div>}
              {msg.searchSuggestions?.map((html, i) => <SearchSuggestions key={i} html={html} />)}
              {msg.actionProposal && <div className="copilot-proposal mt-3 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-3 py-3 sm:px-4"><div className="flex items-center gap-2 text-sm font-semibold text-slate-800"><PencilLine className="size-4 shrink-0 text-brand-600" /><span>{titles()[msg.actionProposal.type] || ct('proposal')}</span></div><span className={`rounded-full px-2 py-1 text-[10px] font-medium ${msg.actionProposal.status === 'executed' ? 'bg-emerald-50 text-emerald-700' : msg.actionProposal.status === 'cancelled' ? 'bg-slate-100 text-slate-500' : 'bg-brand-50 text-brand-700'}`}>{ct(msg.actionProposal.status === 'executed' ? 'savedStatus' : msg.actionProposal.status === 'cancelled' ? 'discardedStatus' : 'readyReview')}</span></div>
                <div className="space-y-4 p-3 sm:p-4">{msg.actionProposal.status === 'executed' || msg.actionProposal.status === 'cancelled' ? <>
                  <p className="break-words text-sm text-slate-600">{msg.actionProposal.resultMessage}</p>{['generate_inventory_pdf', 'generate_image'].includes(msg.actionProposal.type) && msg.actionProposal.status === 'executed' && <Button variant="outline" className="min-h-11 rounded-xl" disabled={locked} onClick={() => setArtifact({ msgId: msg.id, proposal: msg.actionProposal! })}>{ct('reopenFile')}</Button>}
                </> : <>
                  <CopilotProposalFields proposal={msg.actionProposal} disabled={locked} update={patch => updateProposal(msg.id, patch)} />
                  {proposalError?.id === msg.id && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800">{proposalError.text}</p>}
                  <div className="flex flex-wrap gap-2"><Button disabled={busy || !!artifact} onClick={() => void execute(msg)} className="min-h-11 flex-1 rounded-xl bg-brand-600 px-3 text-sm text-white hover:bg-brand-700"><Check className="mr-1 size-4 shrink-0" />{ct(['generate_inventory_pdf', 'generate_image'].includes(msg.actionProposal.type) ? 'reviewFile' : 'confirmAction')}</Button><Button variant="outline" className="min-h-11 rounded-xl" disabled={busy || !!artifact} onClick={() => void completeProposal(msg.id, msg.actionProposal!, ct('discarded'), 'cancelled')}>{ct('discard')}</Button></div>
                </>}</div>
              </div>}
              {!!msg.actions?.length && <div className="mt-3 flex flex-wrap gap-2">{msg.actions.filter(a => /^\/(home|locations|bin-details\/[a-zA-Z0-9_-]+)$/.test(a.path)).map((a, i) => <Button key={i} variant="outline" className="min-h-11 max-w-full rounded-xl whitespace-normal text-xs" disabled={locked} onClick={() => { navigate(a.path); setIsOpen(false); }}>{a.label}<ChevronRight className="ml-1 size-3" /></Button>)}</div>}
              {!!msg.suggestedQuestions?.length && msg.id === messages[messages.length - 1]?.id && <div className="mt-3 flex flex-wrap gap-2">{msg.suggestedQuestions.map((q, i) => <button key={i} disabled={locked || limitReached} onClick={() => void send(q)} className="min-h-11 rounded-xl border border-slate-200 px-3 py-2 text-left text-xs text-brand-700 disabled:opacity-50">{q}</button>)}</div>}
            </article>)}</div><div ref={bottom} />
          </div>}
          <footer className={`copilot-footer ${callActive && voiceMode === 'voice' ? 'copilot-footer-voice' : ''}`}>
            {callActive && voiceMode === 'voice' ? (
              <div className="copilot-voice-dock">
                <button
                  type="button"
                  className={`copilot-voice-dock-btn ${micMuted ? 'is-muted' : ''}`}
                  aria-label={ct(micMuted ? 'unmuteCall' : 'muteCall')}
                  aria-pressed={micMuted}
                  onClick={() => {
                    const next = !micMuted;
                    if (liveState === 'standby') webWakeWordService.setMuted(next);
                    else voiceStream.current?.mute(next);
                    setMicMuted(next);
                  }}
                >
                  {micMuted ? <MicOff className="size-6" /> : <Mic className="size-6" />}
                </button>
                <button
                  type="button"
                  className="copilot-voice-dock-btn is-hangup"
                  aria-label={ct('endCall')}
                  onClick={cancelVoice}
                >
                  <PhoneOff className="size-6" />
                </button>
              </div>
            ) : callActive ? (
              <div className="copilot-call-controls">
                <div className="copilot-call-status">
                  <span role="status"><span className={`copilot-live-dot ${micMuted ? 'is-muted' : ''}`} /><span>{ct('voiceLive')}</span><span className="copilot-call-timer">{callDurationLabel}</span></span>
                  <div className="flex items-center gap-1">
                    <Button size="icon" variant="ghost" className="copilot-mute-button" aria-label={ct(micMuted ? 'unmuteCall' : 'muteCall')} aria-pressed={micMuted} onClick={() => { const next = !micMuted; if (liveState === 'standby') webWakeWordService.setMuted(next); else voiceStream.current?.mute(next); setMicMuted(next); }}>{micMuted ? <MicOff className="size-4" /> : <Mic className="size-4" />}</Button>
                    <Button type="button" variant="ghost" size="sm" className="h-9 rounded-full px-3 text-xs" onClick={() => setVoiceMode('voice')}><AudioLines className="mr-1 size-3.5" />{ct('switchToVoice')}</Button>
                    <Button size="icon" variant="ghost" aria-label={ct('endCall')} className="size-9 rounded-full bg-red-500 text-white hover:bg-red-600" onClick={cancelVoice}><PhoneOff className="size-4" /></Button>
                  </div>
                </div>
              </div>
            ) : null}
            {voiceWarning && <p role="status" className="mb-2 text-xs leading-relaxed text-amber-800">{voiceWarning}</p>}
            {billingCta && (
              <div role="alert" className="mb-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 space-y-2">
                <p className="leading-relaxed">
                  {ct(billingCta.code)}
                  {billingCta.requiredTokens ? ` (${ct('tokensRequiredCta', { tokens: billingCta.requiredTokens })})` : ''}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => { setIsOpen(false); navigate('/tokensai'); }}
                    className="h-8 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs px-3 gap-1.5"
                  >
                    <Coins className="size-3.5 text-amber-400" />
                    <span>{ct('buyTokensAction')}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => { setIsOpen(false); navigate('/subscription'); }}
                    className="h-8 rounded-lg border-amber-300 bg-white hover:bg-amber-100/60 text-amber-950 text-xs px-3"
                  >
                    {ct('upgradePlanAction')}
                  </Button>
                </div>
              </div>
            )}
            {limitReached && <p className="mb-2 text-xs text-amber-800">{ct('maxMessagesDynamic', { max: maxMessagesPerChat })}</p>}
            <form className={callActive && voiceMode === 'voice' ? 'hidden' : 'copilot-composer'} onSubmit={e => { e.preventDefault(); if (callActive) sendLiveText(); else void send(); }}>
              {attached && <div className="mb-2 flex min-w-0 items-center gap-2 rounded-xl border bg-white p-2 text-xs"><img src={attached.previewUrl} className="size-10 shrink-0 rounded-lg object-cover" alt={ct('photoToSend')} /><span className="min-w-0 flex-1 truncate">{attached.name}</span><Button type="button" size="icon" variant="ghost" className="size-11" aria-label={ct('removePhoto')} disabled={locked} onClick={() => setAttached(undefined)}><X className="size-4" /></Button></div>}
              <textarea ref={composer} rows={1} aria-label={ct('queryLabel')} value={query} maxLength={6000}
                onChange={e => { setQuery(e.target.value); scrollToBottom(false); }}
                onFocus={() => scrollToBottom(false)}
                disabled={(callActive ? voiceMode === 'voice' : locked) || limitReached} placeholder={ct(callActive ? 'textCallPlaceholder' : listening ? 'listeningDictation' : 'queryPlaceholder')}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer:fine)').matches) { e.preventDefault(); if (callActive) sendLiveText(); else void send(); } }}
                className="block max-h-28 min-h-12 w-full resize-none border-0 bg-transparent px-2 py-1.5 text-base leading-relaxed text-slate-800 outline-none placeholder:text-slate-400 disabled:opacity-50 sm:text-sm" />
              <div className="copilot-composer-toolbar">
                <div className="copilot-composer-tools"><input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={e => { pickFile(e.target.files?.[0]); e.target.value = ''; }} /><Button type="button" size="icon" variant="ghost" className="copilot-tool-button" aria-label={ct('attachPhoto')} title={ct('attachPhoto')} disabled={locked || limitReached || (!quota && filesCount >= MAX_FILES_PER_USER)} onClick={() => fileInput.current?.click()}><Paperclip className="size-4" /></Button><Button type="button" size="icon" variant="ghost" className="copilot-tool-button" aria-label={ct(listening ? 'stopDictation' : 'dictateQuery')} title={ct(listening ? 'stopDictation' : 'dictateQuery')} aria-pressed={listening} disabled={locked || limitReached} onClick={() => { if (!voiceService.isSupported()) { toast.error(ct('unsupportedDictation')); return; } voiceService.toggleListening(t => setQuery(t), setListening, language); }}>{listening ? <MicOff className="size-4 text-red-600" /> : <Mic className="size-4" />}</Button><button type="button" aria-label={ct('startCall')} disabled={busy || !!artifact || limitReached || !!attached} className="copilot-call-button flex min-h-11 min-w-0 items-center gap-1.5 rounded-xl px-2 text-xs font-medium disabled:opacity-50" onClick={() => void startCall()}><Phone className="size-4 shrink-0" /><span>{ct('callAction')}</span></button></div>
                <Button type="submit" size="icon" aria-label={ct('sendQuery')} disabled={limitReached || (callActive ? !query.trim() : locked || !query.trim() && !attached)} className="copilot-send">{busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}</Button>
              </div>
            </form>
            <p className="copilot-confirm-hint"><ShieldCheck className="size-3 shrink-0" />{ct('confirmHint')}</p>
            {location.pathname.startsWith('/bin-details/') && !binId && <p className="mt-1 text-center text-[10px] text-slate-400">{ct('focusHint')}</p>}
          </footer>
        </>}
      </DialogContent>
    </Dialog>

    {artifact && <CopilotArtifactEditor key={artifact.msgId} requestId={artifact.msgId} proposal={artifact.proposal} userName={currentUser?.displayName || ct('user')} binName={context?.activeBin?.name} locationName={context?.activeBin?.location?.name} onClose={() => setArtifact(null)} onBuyTokens={() => { setArtifact(null); setIsOpen(false); navigate('/tokensai'); }} onBillingUpdate={applyBillingUpdate} onComplete={(data, resultMessage) => {
      void completeProposal(artifact.msgId, {
        ...artifact.proposal,
        data
      }, resultMessage);
    }} />}
  </>;
}
