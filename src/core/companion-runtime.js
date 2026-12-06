// Antigravity Launcher — Injected Companion Runtime
// Runs inside Antigravity desktop renderer (via CDP) and is also Node-importable for unit testing.
// Features:
//   1. Real-time session state monitor (running / question-awaiting / completed-unread)
//   2. Web Audio sound alerts on session completion & question/attention needed
//   3. Compact right-side status count badges on both Project rows and Partition headers
(function (root) {
  'use strict';

  const G = root || (typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null);
  if (!G) return;

  const STYLE_ID = 'ag-launcher-companion-css';
  const ATTR_OWNED = 'data-ag-launcher-companion';
  const PARTITIONS_STORAGE_KEY = 'ag-prism:project-partitions.v1';
  const EVENT_BINDING = '__agLauncherCompanionEvent';

  const RUNNING_DOM_SEL = [
    '[data-testid="input-cancel-button"]',
    '[data-testid="stop-button"]',
    '[data-testid="cancel-button"]',
    '[data-testid="agent-loading"]',
    '[data-testid="thinking-collapsible-trigger"][data-op-thought-state="streaming"]',
  ].join(', ');

  const QUESTION_DOM_SEL = [
    '[data-testid="interaction-takeover-card"]',
    '[data-testid="ask-question-option"]',
    '.agy-takeover-frame',
    '.agy-takeover-card',
  ].join(', ');

  const SUBAGENT_SEL = [
    '[data-testid="subagent-tab-conversation"]',
    '[data-testid="side-question-tab-content"]',
    '[data-testid="side-question-tab-conversation"]',
  ].join(', ');

  const CONV_VIEW_SEL = '[data-testid="conversation-view"]';

  const COMPANION_CSS = [
    '.ag-lch-badges{display:inline-flex;align-items:center;gap:3px;flex-shrink:0;pointer-events:none;user-select:none;font-family:var(--font-sans,system-ui,sans-serif);font-variant-numeric:tabular-nums;line-height:1;transition:opacity .14s ease;}',
    '.ag-lch-badges[hidden]{display:none!important;}',
    '.ag-lch-badges--sec{margin-left:auto;margin-right:2px;}',
    '.ag-lch-badges--proj{position:absolute;right:6px;top:50%;transform:translateY(-50%);z-index:1;}',
    '.ag-lch-badges--native{position:absolute;right:8px;top:50%;transform:translateY(-50%);z-index:2;}',
    '.ag-lch-badges--native-sec{position:absolute;right:30px;top:50%;transform:translateY(-50%);z-index:2;}',
    '.ag-prism-part-proj-row:is(:hover,:focus-within) .ag-lch-badges--proj{opacity:0;}',
    '[data-sidebar-section-drop-id]:is(:hover,:focus-within) .ag-lch-badges--native{opacity:0;}',
    '.ag-lch-badge{display:inline-flex;align-items:center;gap:3px;height:17px;padding:0 5px;border-radius:999px;font-size:10.5px;font-weight:600;letter-spacing:.01em;border:1px solid transparent;white-space:nowrap;}',
    '.ag-lch-badge--run{color:#38BDF8;background:rgba(56,189,248,.13);border-color:rgba(56,189,248,.24);}',
    '.ag-lch-badge--ask{color:#FBBF24;background:rgba(251,191,36,.16);border-color:rgba(251,191,36,.34);box-shadow:0 0 10px -3px rgba(251,191,36,.42);}',
    '.ag-lch-badge--done{color:#34D399;background:rgba(52,211,153,.13);border-color:rgba(52,211,153,.24);}',
    'html[data-ag-cs-theme="light"] .ag-lch-badge--run,body:is(.theme-light,.light-theme,.light) .ag-lch-badge--run{color:#0369A1;background:rgba(2,132,199,.11);border-color:rgba(2,132,199,.24);}',
    'html[data-ag-cs-theme="light"] .ag-lch-badge--ask,body:is(.theme-light,.light-theme,.light) .ag-lch-badge--ask{color:#B45309;background:rgba(217,119,6,.13);border-color:rgba(217,119,6,.30);box-shadow:none;}',
    'html[data-ag-cs-theme="light"] .ag-lch-badge--done,body:is(.theme-light,.light-theme,.light) .ag-lch-badge--done{color:#047857;background:rgba(5,150,105,.11);border-color:rgba(5,150,105,.24);}',
    '.ag-lch-dot{width:5px;height:5px;border-radius:999px;background:currentColor;flex-shrink:0;}',
    '.ag-lch-badge--run .ag-lch-dot{animation:agLchPulse 1.4s ease-in-out infinite;}',
    '.ag-lch-badge--ask .ag-lch-ico{font-size:10px;font-weight:800;line-height:1;animation:agLchAskPulse 1.8s ease-in-out infinite;}',
    '.ag-lch-badge--done .ag-lch-ico{font-size:9.5px;font-weight:700;line-height:1;}',
    '@keyframes agLchPulse{0%,100%{opacity:.4;transform:scale(.82);}50%{opacity:1;transform:scale(1.12);}}',
    '@keyframes agLchAskPulse{0%,100%{opacity:.78;}50%{opacity:1;}}',
    '@media (prefers-reduced-motion:reduce){.ag-lch-badge--run .ag-lch-dot,.ag-lch-badge--ask .ag-lch-ico{animation:none!important;}}',
  ].join('');

  const safe = (fn) => { try { return fn(); } catch { return undefined; } };
  const isObj = (v) => Boolean(v && typeof v === 'object');
  const isStr = (v) => typeof v === 'string';
  const isFn = (v) => typeof v === 'function';
  const isArr = Array.isArray;

  function normalizeUriKey(raw) {
    if (!isStr(raw)) return '';
    let s = raw.trim();
    if (!s) return '';
    if (/^file:\/\//i.test(s)) {
      s = s.replace(/^file:\/\//i, '');
      try { s = decodeURIComponent(s); } catch {}
      if (/^\/[a-zA-Z]:/.test(s)) s = s.slice(1);
    }
    if (s.startsWith('\\\\?\\')) s = s.slice(4);
    const wsl = s.match(/^\/mnt\/([a-zA-Z])(?:\/(.*))?$/);
    if (wsl) {
      const rest = String(wsl[2] || '').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
      return rest ? `${wsl[1].toLowerCase()}:/${rest.toLowerCase()}` : `${wsl[1].toLowerCase()}:/`;
    }
    s = s.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/g, '');
    if (/^[a-zA-Z]:$/.test(s)) return `${s.toLowerCase()}/`;
    if (/^[a-zA-Z]:\//.test(s)) return s.toLowerCase();
    return s || '/';
  }

  function isVisibleConversation(s) {
    if (!isObj(s)) return false;
    if (s.killed || s.archived || s.annotations?.archived || s.annotations?.hidden || s.forkParentConversationId) return false;
    const meta = s.trajectoryMetadata || {};
    if (meta.parentConversationId || meta.isBattleModeFork || meta.sourceMetadata?.hideFromConversationList) return false;
    const tt = s.trajectoryType;
    return tt !== 'SIDE_QUESTION' && tt !== 'COMMIT_MESSAGE_GENERATION' && tt !== 2 && tt !== 3;
  }

  function isSummaryQuestion(s) {
    if (!isObj(s)) return false;
    if (
      s.waitingForUser ||
      s.isWaitingForUser ||
      s.awaitingUserInput ||
      s.awaitingDecision ||
      s.hasPendingInteraction ||
      s.hasPendingUserInteraction ||
      s.hasPendingApproval ||
      s.hasPendingQuestion ||
      s.needsAttention ||
      s.needsUserInput ||
      s.requiresUserInput ||
      s.pendingConfirmation ||
      s.hasWaitingSteps ||
      s.annotations?.needsAttention ||
      s.annotations?.waitingForUser ||
      Number(s.waitingStepCount) > 0 ||
      Number(s.pendingInteractionCount) > 0 ||
      Number(s.pendingApprovalCount) > 0
    ) {
      return true;
    }
    if (isStr(s.status)) {
      if (/wait|question|pending|approval|confirm|attention|needs?_?input|awaiting|paused/i.test(s.status)) {
        return true;
      }
    }
    if (isStr(s.stepStatus) && /wait|pending|approval|question/i.test(s.stepStatus)) {
      return true;
    }
    return false;
  }

  function isSummaryRunning(s) {
    if (!isObj(s)) return false;
    const st = s.status;
    return (
      st === 2 ||
      st === 'RUNNING' ||
      st === 'CASCADE_RUN_STATUS_RUNNING' ||
      Boolean(s.notFullyIdle || s.hasRunningSubagents || s.hasActiveChildren || s.hasActivity)
    );
  }

  function isSummaryErrorOrCanceled(s) {
    if (!isObj(s)) return false;
    if (s.hasError || s.cancelled || s.canceled) return true;
    if (s.status === 3) return true;
    if (isStr(s.status) && /cancel|abort|error|fail/i.test(s.status)) return true;
    return false;
  }

  function isSummaryUnread(s) {
    if (!isObj(s)) return false;
    return Boolean(s.annotations?.markedAsUnread || s.markedAsUnread || s.unread || s.hasUnread);
  }

  // Priority: question > running > completed (unread) > idle
  function classifyConversation(summary, signals = {}) {
    if (signals.domQuestion || signals.storeQuestion || signals.sidebarQuestion || isSummaryQuestion(summary)) {
      return 'question';
    }
    if (signals.domRunning || signals.sidebarRunning || isSummaryRunning(summary)) {
      return 'running';
    }
    if (signals.sessionCompletedUnread || signals.sidebarUnread || isSummaryUnread(summary)) {
      return 'completed';
    }
    return 'idle';
  }

  function createSessionTracker() {
    let initialized = false;
    const prevStates = new Map();
    const sessionCompletedUnread = new Set();

    function markRead(cascadeId) {
      if (cascadeId) sessionCompletedUnread.delete(cascadeId);
    }

    function update(conversations, { activeCid = '', windowFocused = true } = {}) {
      const events = [];
      const currentIds = new Set();
      const classified = new Map();

      if (activeCid && windowFocused) {
        sessionCompletedUnread.delete(activeCid);
      }

      for (const conv of conversations) {
        const cid = conv.cascadeId;
        if (!cid) continue;
        currentIds.add(cid);

        const prev = prevStates.get(cid);
        const baseSignals = {
          domQuestion: Boolean(conv.domQuestion),
          storeQuestion: Boolean(conv.storeQuestion),
          sidebarQuestion: Boolean(conv.sidebarQuestion),
          domRunning: Boolean(conv.domRunning),
          sidebarRunning: Boolean(conv.sidebarRunning),
          sidebarUnread: Boolean(conv.sidebarUnread),
          sessionCompletedUnread: sessionCompletedUnread.has(cid),
        };

        let next = classifyConversation(conv.summary, baseSignals);

        if (initialized) {
          if (next === 'question' && prev !== 'question') {
            events.push({ kind: 'question', cascadeId: cid, title: conv.title || '' });
          } else if (prev === 'running' && (next === 'idle' || next === 'completed')) {
            if (!isSummaryErrorOrCanceled(conv.summary)) {
              if (cid !== activeCid || !windowFocused) {
                sessionCompletedUnread.add(cid);
                next = 'completed';
              }
              events.push({ kind: 'complete', cascadeId: cid, title: conv.title || '' });
            }
          }
        }

        if (next === 'running' || next === 'question') {
          sessionCompletedUnread.delete(cid);
        }

        prevStates.set(cid, next);
        classified.set(cid, next);
      }

      for (const oldId of Array.from(prevStates.keys())) {
        if (!currentIds.has(oldId)) {
          prevStates.delete(oldId);
          sessionCompletedUnread.delete(oldId);
        }
      }

      initialized = true;
      return { events, classified, sessionCompletedUnread: new Set(sessionCompletedUnread) };
    }

    function reset() {
      initialized = false;
      prevStates.clear();
      sessionCompletedUnread.clear();
    }

    return { update, markRead, reset, isInitialized: () => initialized };
  }

  function zeroCounts() {
    return { running: 0, question: 0, completed: 0 };
  }

  function addCounts(target, delta) {
    target.running += delta.running || 0;
    target.question += delta.question || 0;
    target.completed += delta.completed || 0;
    return target;
  }

  function aggregateCounts({ projects = [], conversationsByProject = new Map(), classified = new Map(), projectToPartition = {} }) {
    const byProject = new Map();
    const byPartition = new Map();
    const unpartitioned = zeroCounts();
    const total = zeroCounts();
    const countedTotalCids = new Set();

    for (const proj of projects) {
      const pid = proj.id;
      const counts = zeroCounts();
      const convs = conversationsByProject.get(pid) || [];
      const seenInProject = new Set();
      for (const conv of convs) {
        const cid = conv.cascadeId;
        if (!cid || seenInProject.has(cid)) continue;
        seenInProject.add(cid);
        const st = classified.get(cid) || 'idle';
        if (st === 'running') counts.running += 1;
        else if (st === 'question') counts.question += 1;
        else if (st === 'completed') counts.completed += 1;

        if (!countedTotalCids.has(cid)) {
          countedTotalCids.add(cid);
          if (st === 'running') total.running += 1;
          else if (st === 'question') total.question += 1;
          else if (st === 'completed') total.completed += 1;
        }
      }
      byProject.set(pid, counts);

      const partId = projectToPartition && Object.prototype.hasOwnProperty.call(projectToPartition, pid)
        ? projectToPartition[pid]
        : '';
      if (partId) {
        if (!byPartition.has(partId)) byPartition.set(partId, zeroCounts());
        addCounts(byPartition.get(partId), counts);
      } else {
        addCounts(unpartitioned, counts);
      }
    }

    return { byProject, byPartition, unpartitioned, total };
  }

  function isElementVisible(el) {
    if (!el || el.hidden === true || el.isConnected === false) return false;
    if (el.getAttribute?.('aria-hidden') === 'true') return false;
    const style = el.style;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
    if (el.closest?.('[hidden], .hidden, [aria-hidden="true"]')) return false;
    if (isFn(el.checkVisibility)) {
      try { if (!el.checkVisibility()) return false; } catch {}
    }
    return true;
  }

  function findFiber(node, prefix = '__reactFiber$') {
    if (!node) return null;
    const key = Object.keys(node).find((k) => k.startsWith(prefix) || (prefix === '__reactContainer$' && k.startsWith('__reactFiber$')));
    return key ? node[key] : null;
  }

  function readStoreAwaitingSet(st) {
    const waiting = new Set();
    if (!isObj(st)) return waiting;

    const inspectMap = (obj) => {
      if (!isObj(obj)) return;
      for (const [cid, val] of Object.entries(obj)) {
        if (!cid || !val) continue;
        if (val === true) { waiting.add(cid); continue; }
        if (isArr(val) && val.length > 0) { waiting.add(cid); continue; }
        if (isObj(val)) {
          if (isSummaryQuestion(val) || (isArr(val.pendingSteps) && val.pendingSteps.length > 0)) {
            waiting.add(cid);
          } else if (isObj(val.interaction) || isObj(val.pendingInteraction) || isObj(val.question)) {
            waiting.add(cid);
          }
        }
      }
    };

    inspectMap(st.pendingInteractions);
    inspectMap(st.waitingConversations);
    inspectMap(st.interactions?.pendingByCascadeId);
    inspectMap(st.interactions?.byConversationId);
    inspectMap(st.conversation?.pendingQuestions);
    inspectMap(st.trajectories);
    inspectMap(st.cascadeTrajectories);
    return waiting;
  }

  function createCompanion(opts = {}) {
    const win = opts.win || (typeof window !== 'undefined' ? window : G);
    const doc = opts.doc || win?.document || null;
    const soundFactory = opts.soundEngineFactory || win?.__agLauncherSoundEngine?.createSoundEngine || G.__agLauncherSoundEngine?.createSoundEngine;

    let cfg = {
      soundAlerts: opts.config?.soundAlerts !== false,
      soundVolume: opts.config?.soundVolume ?? 0.75,
      groupBadges: opts.config?.groupBadges !== false,
    };

    let destroyed = false;
    let store = opts.hostStore || null;
    let services = opts.hostServices || null;
    let storeUnsub = null;
    let pmsUnsub = null;
    let mo = null;
    let pollTimer = 0;
    let rafId = 0;
    let lastStatusPushSig = '';
    const cleanups = [];

    const soundEngine = isFn(soundFactory)
      ? soundFactory({ win, doc, minGapMs: 900, autoUnlock: true })
      : null;
    const tracker = createSessionTracker();

    function sendBridgeEvent(payload) {
      const fn = win?.[EVENT_BINDING] || G?.[EVENT_BINDING];
      if (!isFn(fn)) return false;
      try {
        fn(JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    }

    function probeHost() {
      if (store && services) {
        bindHostSubscriptions();
        return true;
      }
      if (!doc) return false;
      const rootEl = doc.getElementById?.('root') || doc.body?.firstElementChild;
      const raw = findFiber(rootEl, '__reactContainer$');
      const start = raw?.current || raw?.stateNode?.current || raw;
      if (!start) return false;
      const seen = new Set();
      const q = [start];
      for (let i = 0; i < q.length && i < 9000; i++) {
        const f = q[i];
        if (!isObj(f) || seen.has(f)) continue;
        seen.add(f);
        const v = f.memoizedProps?.value;
        if (!store && v?.store?.getState) store = v.store;
        if (!services && v?.core?.projectManagementService) services = v;
        if (store && services) break;
        if (f.child) q.push(f.child);
        if (f.sibling) q.push(f.sibling);
      }
      bindHostSubscriptions();
      return Boolean(store && services);
    }

    function bindHostSubscriptions() {
      if (destroyed) return;
      if (store && !storeUnsub && isFn(store.subscribe)) {
        storeUnsub = store.subscribe(() => scheduleTick());
      }
      const pms = services?.core?.projectManagementService;
      if (pms && !pmsUnsub && isFn(pms.onDidAnyProjectChange)) {
        const disp = safe(() => pms.onDidAnyProjectChange(() => scheduleTick()));
        if (isFn(disp?.dispose)) pmsUnsub = () => safe(() => disp.dispose());
        else if (isFn(disp)) pmsUnsub = disp;
      }
    }

    function ensureStyle() {
      if (!doc || destroyed) return;
      const head = doc.head || doc.documentElement;
      if (!head) return;
      if (!doc.getElementById?.(STYLE_ID)) {
        const st = doc.createElement('style');
        st.id = STYLE_ID;
        st.setAttribute(ATTR_OWNED, '1');
        st.setAttribute('data-ag-owned', '1');
        st.textContent = COMPANION_CSS;
        head.appendChild(st);
      }
    }

    function getActiveCascadeId() {
      const pathname = String(win?.location?.pathname || '');
      const m = pathname.match(/\/c\/([^/?#]+)/);
      if (m && m[1]) return safe(() => decodeURIComponent(m[1])) || m[1];
      const selRow = doc?.querySelector?.('[data-testid="conversation-row-sidebar"][data-selected="true"], .ag-prism-part-conv-row[data-selected="true"]');
      return String(selRow?.getAttribute?.('data-cascade-id') || '').trim();
    }

    function readDomPaneSignals(activeCid) {
      const domRunning = new Set();
      const domQuestion = new Set();
      if (!doc?.querySelectorAll) return { domRunning, domQuestion };

      const views = doc.querySelectorAll(CONV_VIEW_SEL);
      const scopes = views.length > 0 ? Array.from(views) : [doc];

      for (const sc of scopes) {
        if (sc !== doc && sc.closest?.(SUBAGENT_SEL)) continue;
        let cid = '';
        if (sc !== doc) {
          cid = String(sc.getAttribute?.('data-cascade-id') || '').trim();
          if (!cid) {
            const inner = sc.querySelector?.('[data-cascade-id]');
            cid = String(inner?.getAttribute?.('data-cascade-id') || '').trim();
          }
        }
        if (!cid) cid = activeCid || '__active__';

        for (const el of sc.querySelectorAll(QUESTION_DOM_SEL)) {
          if (!el.closest?.(SUBAGENT_SEL) && isElementVisible(el)) {
            domQuestion.add(cid);
            break;
          }
        }
        for (const el of sc.querySelectorAll(RUNNING_DOM_SEL)) {
          if (!el.closest?.(SUBAGENT_SEL) && isElementVisible(el)) {
            domRunning.add(cid);
            break;
          }
        }
      }
      return { domRunning, domQuestion };
    }

    function readSidebarRowSignals() {
      const sidebarRunning = new Set();
      const sidebarQuestion = new Set();
      const sidebarUnread = new Set();
      if (!doc?.querySelectorAll) return { sidebarRunning, sidebarQuestion, sidebarUnread };

      const rows = doc.querySelectorAll('[data-testid="conversation-row-sidebar"][data-cascade-id], .ag-prism-part-conv-row[data-cascade-id]');
      for (const row of rows) {
        const cid = String(row.getAttribute?.('data-cascade-id') || '').trim();
        if (!cid) continue;
        const wrap = row.closest?.('.ag-pp-cw') || row;
        const stAttr = String(row.getAttribute?.('data-status') || row.getAttribute?.('aria-label') || '').toLowerCase();
        if (
          row.getAttribute?.('data-needs-attention') === 'true' ||
          row.getAttribute?.('data-waiting-for-user') === 'true' ||
          /waiting|attention|approval|question|待处理|等待确认|等待回复/i.test(stAttr) ||
          row.querySelector?.('[data-testid="needs-attention-indicator"], [data-testid="waiting-indicator"], [data-status="waiting"]')
        ) {
          sidebarQuestion.add(cid);
        }
        if (
          row.getAttribute?.('data-ag-cs-row-running') === '1' ||
          row.getAttribute?.('data-running') === 'true' ||
          row.querySelector?.('.ag-prism-part-spinner, [data-testid="running-indicator"]')
        ) {
          sidebarRunning.add(cid);
        }
        if (
          wrap.getAttribute?.('data-unread') === '1' ||
          wrap.getAttribute?.('data-unread') === 'true' ||
          row.getAttribute?.('data-unread') === 'true'
        ) {
          sidebarUnread.add(cid);
        }
      }
      return { sidebarRunning, sidebarQuestion, sidebarUnread };
    }

    function readProjectsAndConversations() {
      probeHost();
      const projects = [];
      const seenPids = new Set();
      const provider = services?.core?.projectManagementService?.projectsStateProvider;
      const list = safe(() => provider?.getState?.()) || [];

      if (isArr(list)) {
        for (const entry of list) {
          if (!isObj(entry)) continue;
          const proj = isObj(entry.project) ? entry.project : entry;
          const id = isStr(proj.id) && proj.id.trim() ? proj.id.trim() : '';
          if (!id || seenPids.has(id)) continue;
          seenPids.add(id);
          const pathKeys = [];
          const addKey = (rawUri) => {
            const k = rawUri ? normalizeUriKey(rawUri) : '';
            if (k && !pathKeys.includes(k)) pathKeys.push(k);
          };
          addKey(proj.path || proj.rootPath || proj.uri?.fsPath || '');
          const resources = proj?.projectResources?.resources;
          if (isArr(resources)) {
            for (const res of resources) {
              const v = res?.type?.value;
              addKey(isStr(v) ? v : v?.folderUri || v?.uri || v?.path || '');
            }
          }
          projects.push({ id, name: String(proj.name || proj.label || id).trim(), pathKeys });
        }
      }

      const conversationsByProject = new Map();
      const pathToProjectIds = new Map();
      for (const p of projects) {
        conversationsByProject.set(p.id, []);
        for (const k of p.pathKeys) {
          if (!pathToProjectIds.has(k)) pathToProjectIds.set(k, []);
          pathToProjectIds.get(k).push(p.id);
        }
      }

      const st = safe(() => store?.getState?.()) || {};
      const summaries = st?.trajectorySummaries?.summaries || st?.conversation?.summaries || st?.cascadeTrajectorySummaries || {};
      const storeAwaiting = readStoreAwaitingSet(st);
      const activeCid = getActiveCascadeId();
      const { domRunning, domQuestion } = readDomPaneSignals(activeCid);
      const { sidebarRunning, sidebarQuestion, sidebarUnread } = readSidebarRowSignals();

      const allConvs = [];
      const seenCids = new Set();

      for (const [cid, s] of Object.entries(summaries)) {
        if (!cid || !isVisibleConversation(s)) continue;
        seenCids.add(cid);

        const matched = new Set();
        const directPid = s.projectId || s.workspaceId || '';
        if (directPid && conversationsByProject.has(directPid)) matched.add(directPid);
        for (const ws of isArr(s.workspaces) ? s.workspaces : []) {
          const uris = isStr(ws)
            ? [ws]
            : [ws?.workspaceFolderAbsoluteUri, ws?.gitRootAbsoluteUri, ws?.uri, ws?.path].filter(Boolean);
          for (const rawUri of uris) {
            const pids = pathToProjectIds.get(normalizeUriKey(rawUri));
            if (pids) for (const pid of pids) matched.add(pid);
          }
        }

        const conv = {
          cascadeId: cid,
          title: String(s.annotations?.title || s.summary || s.title || '').trim(),
          summary: s,
          domRunning: domRunning.has(cid),
          domQuestion: domQuestion.has(cid),
          storeQuestion: storeAwaiting.has(cid),
          sidebarRunning: sidebarRunning.has(cid),
          sidebarQuestion: sidebarQuestion.has(cid),
          sidebarUnread: sidebarUnread.has(cid),
        };
        allConvs.push(conv);
        for (const pid of matched) {
          conversationsByProject.get(pid).push(conv);
        }
      }

      // Fallback when store is unavailable or active pane is not yet in summaries
      for (const cid of new Set([...domRunning, ...domQuestion])) {
        if (!seenCids.has(cid)) {
          allConvs.push({
            cascadeId: cid,
            title: '',
            summary: {},
            domRunning: domRunning.has(cid),
            domQuestion: domQuestion.has(cid),
            storeQuestion: storeAwaiting.has(cid),
            sidebarRunning: sidebarRunning.has(cid),
            sidebarQuestion: sidebarQuestion.has(cid),
            sidebarUnread: sidebarUnread.has(cid),
          });
        }
      }

      return { projects, conversationsByProject, allConvs, activeCid };
    }

    function readProjectToPartitionMap() {
      const fromApi = safe(() => win?.__agPrismProjectPartitions?.getState?.()?.projectToPartition);
      if (isObj(fromApi)) return fromApi;

      const fromLs = safe(() => JSON.parse(win?.localStorage?.getItem?.(PARTITIONS_STORAGE_KEY) || ''))?.projectToPartition;
      if (isObj(fromLs)) return fromLs;

      const map = Object.create(null);
      if (doc?.querySelectorAll) {
        for (const sec of doc.querySelectorAll('.ag-prism-part-section[data-part-id]')) {
          const partId = sec.getAttribute('data-part-id');
          if (!partId) continue;
          for (const pr of sec.querySelectorAll('.ag-prism-part-project[data-project-id]')) {
            const pid = pr.getAttribute('data-project-id');
            if (pid) map[pid] = partId;
          }
        }
      }
      return map;
    }

    function isZhLocale() {
      const lang = String(
        doc?.documentElement?.getAttribute?.('data-ag-cs-lang') ||
        doc?.documentElement?.lang ||
        win?.navigator?.language ||
        'zh'
      ).toLowerCase();
      return lang.startsWith('zh');
    }

    function buildBadgeNode(containerClass, counts) {
      const zh = isZhLocale();
      const wrap = doc.createElement('span');
      wrap.className = `ag-lch-badges ${containerClass}`;
      wrap.setAttribute(ATTR_OWNED, '1');
      wrap.setAttribute('data-ag-owned', '1');
      wrap.setAttribute('translate', 'no');
      wrap.setAttribute('data-ag-no-i18n', '');
      wrap.setAttribute('aria-label', zh
        ? `执行中 ${counts.running}，待处理 ${counts.question}，已完成 ${counts.completed}`
        : `Running ${counts.running}, Needs input ${counts.question}, Completed ${counts.completed}`);
      updateBadgeNode(wrap, counts);
      return wrap;
    }

    function updateBadgeNode(wrap, counts) {
      const r = counts?.running || 0;
      const q = counts?.question || 0;
      const d = counts?.completed || 0;
      const sig = `${r}:${q}:${d}`;
      if (wrap.getAttribute('data-sig') === sig) return;
      wrap.setAttribute('data-sig', sig);

      if (r === 0 && q === 0 && d === 0) {
        wrap.hidden = true;
        wrap.textContent = '';
        return;
      }

      const zh = isZhLocale();
      wrap.hidden = false;
      wrap.textContent = '';

      if (r > 0) {
        const pill = doc.createElement('span');
        pill.className = 'ag-lch-badge ag-lch-badge--run';
        pill.title = zh ? `正在执行：${r}` : `Running: ${r}`;
        const dot = doc.createElement('span');
        dot.className = 'ag-lch-dot';
        const num = doc.createElement('span');
        num.textContent = String(r);
        pill.appendChild(dot);
        pill.appendChild(num);
        wrap.appendChild(pill);
      }

      if (q > 0) {
        const pill = doc.createElement('span');
        pill.className = 'ag-lch-badge ag-lch-badge--ask';
        pill.title = zh ? `有疑问待处理：${q}` : `Needs attention: ${q}`;
        const ico = doc.createElement('span');
        ico.className = 'ag-lch-ico';
        ico.textContent = '?';
        const num = doc.createElement('span');
        num.textContent = String(q);
        pill.appendChild(ico);
        pill.appendChild(num);
        wrap.appendChild(pill);
      }

      if (d > 0) {
        const pill = doc.createElement('span');
        pill.className = 'ag-lch-badge ag-lch-badge--done';
        pill.title = zh ? `已完成未读：${d}` : `Completed unread: ${d}`;
        const ico = doc.createElement('span');
        ico.className = 'ag-lch-ico';
        ico.textContent = '✓';
        const num = doc.createElement('span');
        num.textContent = String(d);
        pill.appendChild(ico);
        pill.appendChild(num);
        wrap.appendChild(pill);
      }
    }

    function upsertBadges(hostEl, containerClass, counts, insertBeforeEl = null) {
      if (!hostEl) return;
      const existing = hostEl.querySelector?.(`:scope > .ag-lch-badges`) ||
        Array.from(hostEl.children || []).find((c) => c.classList?.contains?.('ag-lch-badges'));
      const hasAny = (counts?.running || 0) + (counts?.question || 0) + (counts?.completed || 0) > 0;
      if (!hasAny) {
        if (existing) existing.remove();
        return;
      }
      if (existing) {
        updateBadgeNode(existing, counts);
        return;
      }
      const node = buildBadgeNode(containerClass, counts);
      if (insertBeforeEl && insertBeforeEl.parentNode === hostEl) {
        hostEl.insertBefore(node, insertBeforeEl);
      } else {
        hostEl.appendChild(node);
      }
    }

    function removeAllBadges() {
      if (!doc?.querySelectorAll) return;
      for (const el of doc.querySelectorAll('.ag-lch-badges')) {
        el.remove();
      }
    }

    function renderBadges(agg) {
      if (!doc?.querySelectorAll) return;
      if (!cfg.groupBadges) {
        removeAllBadges();
        return;
      }
      ensureStyle();

      // 1) Obsidian Prism Partition Headers (.ag-prism-part-section > .ag-prism-part-sec-head)
      for (const sec of doc.querySelectorAll('.ag-prism-part-section[data-part-id]')) {
        const partId = sec.getAttribute('data-part-id');
        const head = sec.querySelector('.ag-prism-part-sec-head');
        if (!partId || !head) continue;
        const actions = head.querySelector('.ag-prism-part-sec-actions');
        const counts = agg.byPartition.get(partId) || zeroCounts();
        upsertBadges(head, 'ag-lch-badges--sec', counts, actions);
      }

      // 2) Obsidian Prism Project Rows (.ag-prism-part-project > .ag-prism-part-proj-row)
      for (const projEl of doc.querySelectorAll('.ag-prism-part-project[data-project-id]')) {
        const pid = projEl.getAttribute('data-project-id');
        const row = projEl.querySelector('.ag-prism-part-proj-row');
        if (!pid || !row) continue;
        const actions = row.querySelector('.ag-prism-part-proj-actions');
        const counts = agg.byProject.get(pid) || zeroCounts();
        upsertBadges(row, 'ag-lch-badges--proj', counts, actions);
      }

      // 3) Native Antigravity Sidebar Project Rows & Main Section Header
      const sidebar = doc.querySelector('[data-testid="conversation-list-sidebar"]');
      if (sidebar) {
        for (const dropRow of sidebar.querySelectorAll('[data-sidebar-section-drop-id]')) {
          const pid = dropRow.getAttribute('data-sidebar-section-drop-id');
          if (!pid || pid === 'standalone') continue;

          if (pid === 'main-section-header') {
            if (dropRow.style && !dropRow.style.position) dropRow.style.position = 'relative';
            upsertBadges(dropRow, 'ag-lch-badges--native-sec', agg.unpartitioned);
            continue;
          }

          const header = dropRow.querySelector('[data-testid="project-header"]');
          if (!header) continue;
          const anchor = header.parentElement || dropRow;
          if (anchor.style && !anchor.style.position) anchor.style.position = 'relative';
          const counts = agg.byProject.get(pid) || zeroCounts();
          upsertBadges(anchor, 'ag-lch-badges--native', counts);
        }
      }
    }

    async function handleSoundEvents(events) {
      if (!cfg.soundAlerts || !events.length) return;
      // If both question and complete occur in the same tick, question takes priority
      const chosen = events.find((e) => e.kind === 'question') || events[0];
      let playedLocally = false;
      if (soundEngine) {
        const res = await soundEngine.play(chosen.kind, { volume: cfg.soundVolume });
        playedLocally = Boolean(res?.played);
      }
      sendBridgeEvent({
        type: 'sound',
        kind: chosen.kind,
        cascadeId: chosen.cascadeId,
        title: chosen.title || '',
        playedLocally,
        ts: Date.now(),
      });
    }

    function tick() {
      if (destroyed) return;
      const { projects, conversationsByProject, allConvs, activeCid } = readProjectsAndConversations();
      const windowFocused = safe(() => (isFn(doc?.hasFocus) ? doc.hasFocus() : true)) !== false;
      const { events, classified } = tracker.update(allConvs, { activeCid, windowFocused });
      const projectToPartition = readProjectToPartitionMap();
      const agg = aggregateCounts({ projects, conversationsByProject, classified, projectToPartition });

      renderBadges(agg);

      if (events.length > 0) {
        void handleSoundEvents(events);
      }

      const statusSig = `${agg.total.running}:${agg.total.question}:${agg.total.completed}:${projects.length}`;
      if (statusSig !== lastStatusPushSig) {
        lastStatusPushSig = statusSig;
        sendBridgeEvent({
          type: 'status',
          counts: agg.total,
          projectCount: projects.length,
          ts: Date.now(),
        });
      }
    }

    function scheduleTick() {
      if (destroyed || rafId) return;
      const sched = isFn(win?.requestAnimationFrame) ? win.requestAnimationFrame.bind(win) : (fn) => setTimeout(fn, 16);
      rafId = sched(() => {
        rafId = 0;
        if (!destroyed) safe(tick);
      });
    }

    function updateConfig(nextCfg = {}) {
      if (destroyed) return;
      if (typeof nextCfg.soundAlerts === 'boolean') cfg.soundAlerts = nextCfg.soundAlerts;
      if (nextCfg.soundVolume !== undefined) cfg.soundVolume = Number(nextCfg.soundVolume);
      if (typeof nextCfg.groupBadges === 'boolean') cfg.groupBadges = nextCfg.groupBadges;
      if (!cfg.groupBadges) removeAllBadges();
      scheduleTick();
    }

    function testSound(kind) {
      if (!soundEngine) return Promise.resolve({ played: false, reason: 'no-engine' });
      return soundEngine.play(kind, { volume: cfg.soundVolume, force: true });
    }

    function start() {
      if (destroyed) return;
      ensureStyle();
      probeHost();

      if (doc && win) {
        const onInteract = () => {
          const cid = getActiveCascadeId();
          if (cid) tracker.markRead(cid);
          scheduleTick();
        };
        const onFocus = () => onInteract();
        for (const [target, ev, fn, cap] of [
          [win, 'focus', onFocus, false],
          [win, 'popstate', onInteract, false],
          [doc, 'click', onInteract, true],
        ]) {
          target.addEventListener?.(ev, fn, cap);
          cleanups.push(() => target.removeEventListener?.(ev, fn, cap));
        }

        const MO = win.MutationObserver || G.MutationObserver;
        if (isFn(MO) && doc.body) {
          mo = new MO((mutations) => {
            if (destroyed) return;
            for (const m of mutations) {
              const t = m.target;
              if (t?.getAttribute?.(ATTR_OWNED) === '1' || t?.closest?.(`[${ATTR_OWNED}="1"]`)) continue;
              if (m.addedNodes?.length) {
                let onlyOwned = true;
                for (const n of m.addedNodes) {
                  if (n.nodeType !== 1 || n.getAttribute?.(ATTR_OWNED) !== '1') {
                    onlyOwned = false;
                    break;
                  }
                }
                if (onlyOwned) continue;
              }
              scheduleTick();
              return;
            }
          });
          mo.observe(doc.body, { childList: true, subtree: true });
        }
      }

      const setInt = isFn(win?.setInterval) ? win.setInterval.bind(win) : setInterval;
      pollTimer = setInt(() => {
        if (!destroyed) safe(tick);
      }, 1100);
      pollTimer?.unref?.();

      safe(tick);
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (rafId) {
        safe(() => (isFn(win?.cancelAnimationFrame) ? win.cancelAnimationFrame(rafId) : clearTimeout(rafId)));
        rafId = 0;
      }
      if (pollTimer) {
        safe(() => (isFn(win?.clearInterval) ? win.clearInterval(pollTimer) : clearInterval(pollTimer)));
        pollTimer = 0;
      }
      if (mo) { safe(() => mo.disconnect()); mo = null; }
      if (storeUnsub) { safe(storeUnsub); storeUnsub = null; }
      if (pmsUnsub) { safe(pmsUnsub); pmsUnsub = null; }
      while (cleanups.length) safe(cleanups.pop());
      removeAllBadges();
      safe(() => doc?.getElementById?.(STYLE_ID)?.remove?.());
      safe(() => soundEngine?.destroy?.());
    }

    start();

    return {
      tick,
      updateConfig,
      testSound,
      destroy,
      getConfig: () => ({ ...cfg }),
      getStatus: () => ({ destroyed, initialized: tracker.isInitialized() }),
    };
  }

  function mountCompanion(opts = {}) {
    const win = opts.win || (typeof window !== 'undefined' ? window : G);
    if (isFn(win?.__agLauncherCompanion?.destroy)) {
      safe(() => win.__agLauncherCompanion.destroy());
    }
    const inst = createCompanion(opts);
    if (win) win.__agLauncherCompanion = inst;
    G.__agLauncherCompanion = inst;
    return inst;
  }

  const api = {
    STYLE_ID,
    ATTR_OWNED,
    EVENT_BINDING,
    COMPANION_CSS,
    normalizeUriKey,
    isVisibleConversation,
    isSummaryQuestion,
    isSummaryRunning,
    isSummaryErrorOrCanceled,
    isSummaryUnread,
    classifyConversation,
    createSessionTracker,
    aggregateCounts,
    createCompanion,
    mountCompanion,
  };

  G.__agLauncherCompanionRuntime = api;
  if (typeof window !== 'undefined') window.__agLauncherCompanionRuntime = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null);
