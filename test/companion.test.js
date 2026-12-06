const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const Config = require('../src/core/config');
const soundMod = require('../src/renderer/sound-engine');
const runtime = require('../src/core/companion-runtime');
const cdp = require('../src/core/companion-cdp');

function makeMockAudioContext(initialState = 'running', resumeState = 'running') {
  const created = { oscillators: [], filters: [], gains: [], panners: [], closed: false };

  function makeParam(initial = 0) {
    return {
      value: initial,
      calls: [],
      setValueAtTime(v, t) { this.value = v; this.calls.push(['set', v, t]); },
      linearRampToValueAtTime(v, t) { this.value = v; this.calls.push(['lin', v, t]); },
      exponentialRampToValueAtTime(v, t) { this.value = v; this.calls.push(['exp', v, t]); },
    };
  }

  class MockAudioContext {
    constructor() {
      this.state = initialState;
      this.currentTime = 1.0;
      this.destination = { kind: 'destination' };
    }
    async resume() {
      this.state = resumeState;
    }
    async close() {
      this.state = 'closed';
      created.closed = true;
    }
    createDynamicsCompressor() {
      return {
        threshold: makeParam(-24),
        knee: makeParam(30),
        ratio: makeParam(12),
        attack: makeParam(0.003),
        release: makeParam(0.25),
        connect() {},
      };
    }
    createGain() {
      const g = { gain: makeParam(1), connect() {} };
      created.gains.push(g);
      return g;
    }
    createBiquadFilter() {
      const f = { type: 'lowpass', Q: makeParam(1), frequency: makeParam(1000), connect() {} };
      created.filters.push(f);
      return f;
    }
    createStereoPanner() {
      const p = { pan: makeParam(0), connect() {} };
      created.panners.push(p);
      return p;
    }
    createOscillator() {
      const o = {
        type: 'sine',
        frequency: makeParam(440),
        detune: makeParam(0),
        startedAt: null,
        stoppedAt: null,
        connect() {},
        start(t) { this.startedAt = t; },
        stop(t) { this.stoppedAt = t; },
      };
      created.oscillators.push(o);
      return o;
    }
  }

  return { MockAudioContext, created };
}

test('sound engine synthesizes ascending crystal arpeggio for complete and warm double-chime for question', async () => {
  const { MockAudioContext, created } = makeMockAudioContext('running');
  const engine = soundMod.createSoundEngine({ AudioContext: MockAudioContext, autoUnlock: false, minGapMs: 500 });

  const r1 = await engine.playComplete({ volume: 0.8 });
  assert.equal(r1.played, true);
  assert.equal(r1.kind, 'complete');
  const completeOscCount = created.oscillators.length;
  assert.ok(completeOscCount >= 10, 'complete chime should layer harmonics across the 5-note arpeggio');
  // Verify ascending fundamental frequencies (D5 < F#5 < A5 < D6 < E6)
  const notes = soundMod.SOUND_PROFILES.complete.notes;
  for (let i = 1; i < notes.length; i++) {
    assert.ok(notes[i].freq > notes[i - 1].freq, 'complete arpeggio notes must ascend');
    assert.ok(notes[i].offset > notes[i - 1].offset, 'complete arpeggio offsets must increase');
  }

  // Cooldown blocks rapid duplicate unless forced
  const rDup = await engine.playComplete({ volume: 0.8 });
  assert.equal(rDup.played, false);
  assert.equal(rDup.reason, 'cooldown');

  const rForced = await engine.playComplete({ volume: 0.8, force: true });
  assert.equal(rForced.played, true);

  // Question sound is independent of complete cooldown
  const r2 = await engine.playQuestion({ volume: 0.7 });
  assert.equal(r2.played, true);
  assert.equal(r2.kind, 'question');
  assert.ok(created.oscillators.length > completeOscCount);
  assert.ok(created.filters.length > 0);
  assert.ok(created.panners.length > 0);

  engine.destroy();
  assert.equal(created.closed, true);
});

test('sound engine handles muted volume and suspended context fallback cleanly', async () => {
  const { MockAudioContext } = makeMockAudioContext('suspended', 'suspended');
  const engine = soundMod.createSoundEngine({ AudioContext: MockAudioContext, autoUnlock: false });

  const muted = await engine.play('complete', { volume: 0 });
  assert.equal(muted.played, false);
  assert.equal(muted.reason, 'muted');

  const suspended = await engine.play('question', { volume: 0.75 });
  assert.equal(suspended.played, false);
  assert.equal(suspended.reason, 'context-suspended');

  assert.equal(soundMod.clampVolume(75), 0.75);
  assert.equal(soundMod.clampVolume(-5), 0);
  assert.equal(soundMod.clampVolume('bad', 0.6), 0.6);
  engine.destroy();
});

test('classifyConversation prioritizes question > running > completed > idle', () => {
  // Running cascade that is awaiting user input MUST classify as question
  assert.equal(
    runtime.classifyConversation({ status: 'RUNNING', waitingForUser: true }, { domRunning: true }),
    'question',
  );
  assert.equal(
    runtime.classifyConversation({ status: 2 }, { domRunning: true, domQuestion: true }),
    'question',
  );
  assert.equal(
    runtime.classifyConversation({ status: 'CASCADE_RUN_STATUS_RUNNING' }),
    'running',
  );
  assert.equal(
    runtime.classifyConversation({ status: 'IDLE', annotations: { markedAsUnread: true } }),
    'completed',
  );
  assert.equal(
    runtime.classifyConversation({ status: 'IDLE' }, { sessionCompletedUnread: true }),
    'completed',
  );
  assert.equal(runtime.classifyConversation({ status: 'IDLE' }), 'idle');
});

test('session tracker suppresses baseline sounds and fires on real transitions only', () => {
  const tracker = runtime.createSessionTracker();

  // Baseline snapshot with already-waiting and already-completed sessions: NO events
  const base = tracker.update([
    { cascadeId: 'c-old-ask', title: 'Old Ask', summary: { waitingForUser: true } },
    { cascadeId: 'c-old-done', title: 'Old Done', summary: { annotations: { markedAsUnread: true } } },
    { cascadeId: 'c-work', title: 'Work Task', summary: { status: 2 } },
    { cascadeId: 'c-cancel', title: 'Cancel Task', summary: { status: 2 } },
  ], { activeCid: 'c-other', windowFocused: true });
  assert.equal(base.events.length, 0);

  // c-work transitions to question -> emits question once
  const t1 = tracker.update([
    { cascadeId: 'c-old-ask', title: 'Old Ask', summary: { waitingForUser: true } },
    { cascadeId: 'c-old-done', title: 'Old Done', summary: { annotations: { markedAsUnread: true } } },
    { cascadeId: 'c-work', title: 'Work Task', summary: { status: 2 }, domQuestion: true },
    { cascadeId: 'c-cancel', title: 'Cancel Task', summary: { status: 2 } },
  ], { activeCid: 'c-other', windowFocused: true });
  assert.deepEqual(t1.events, [{ kind: 'question', cascadeId: 'c-work', title: 'Work Task' }]);

  // Staying in question does NOT re-trigger
  const t2 = tracker.update([
    { cascadeId: 'c-work', title: 'Work Task', summary: { status: 2 }, domQuestion: true },
    { cascadeId: 'c-cancel', title: 'Cancel Task', summary: { status: 2 } },
  ], { activeCid: 'c-other', windowFocused: true });
  assert.equal(t2.events.length, 0);

  // User answers -> resumes running; c-cancel gets cancelled with error -> no complete chime
  const t3 = tracker.update([
    { cascadeId: 'c-work', title: 'Work Task', summary: { status: 2 } },
    { cascadeId: 'c-cancel', title: 'Cancel Task', summary: { status: 3, hasError: true } },
  ], { activeCid: 'c-other', windowFocused: true });
  assert.equal(t3.events.length, 0);

  // c-work finishes while in background -> emits complete and marks unread completed
  const t4 = tracker.update([
    { cascadeId: 'c-work', title: 'Work Task', summary: { status: 'IDLE' } },
    { cascadeId: 'c-cancel', title: 'Cancel Task', summary: { status: 3, hasError: true } },
  ], { activeCid: 'c-other', windowFocused: true });
  assert.deepEqual(t4.events, [{ kind: 'complete', cascadeId: 'c-work', title: 'Work Task' }]);
  assert.equal(t4.classified.get('c-work'), 'completed');

  // Opening c-work in focused window clears unread completed state
  const t5 = tracker.update([
    { cascadeId: 'c-work', title: 'Work Task', summary: { status: 'IDLE' } },
  ], { activeCid: 'c-work', windowFocused: true });
  assert.equal(t5.classified.get('c-work'), 'idle');
});

test('aggregateCounts rolls up per-project, per-partition, unpartitioned, and deduplicated totals', () => {
  const projects = [
    { id: 'p1', name: 'Launcher' },
    { id: 'p2', name: 'Prism' },
    { id: 'p3', name: 'Standalone' },
  ];
  const conversationsByProject = new Map([
    ['p1', [{ cascadeId: 'c1' }, { cascadeId: 'c2' }]],
    ['p2', [{ cascadeId: 'c3' }, { cascadeId: 'c4' }]],
    ['p3', [{ cascadeId: 'c5' }]],
  ]);
  const classified = new Map([
    ['c1', 'running'],
    ['c2', 'question'],
    ['c3', 'running'],
    ['c4', 'completed'],
    ['c5', 'completed'],
  ]);
  const agg = runtime.aggregateCounts({
    projects,
    conversationsByProject,
    classified,
    projectToPartition: { p1: 'part-work', p2: 'part-work' },
  });

  assert.deepEqual(agg.byProject.get('p1'), { running: 1, question: 1, completed: 0 });
  assert.deepEqual(agg.byProject.get('p2'), { running: 1, question: 0, completed: 1 });
  assert.deepEqual(agg.byProject.get('p3'), { running: 0, question: 0, completed: 1 });
  assert.deepEqual(agg.byPartition.get('part-work'), { running: 2, question: 1, completed: 1 });
  assert.deepEqual(agg.unpartitioned, { running: 0, question: 0, completed: 1 });
  assert.deepEqual(agg.total, { running: 2, question: 1, completed: 2 });
});

test('CDP helpers validate port files, filter targets, and emit syntactically valid inject bundle', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cdp-port-'));
  try {
    const portFile = path.join(dir, 'DevToolsActivePort');
    assert.equal(cdp.readCdpPort(portFile), null);
    fs.writeFileSync(portFile, '54321\n/devtools/browser/abc\n');
    assert.equal(cdp.readCdpPort(portFile), 54321);
    fs.writeFileSync(portFile, 'not-a-port\n');
    assert.equal(cdp.readCdpPort(portFile), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(cdp.isEligibleTarget({
    type: 'page',
    url: 'vscode-file://vscode-app/workbench.html',
    title: 'Antigravity',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/1',
  }), true);
  assert.equal(cdp.isEligibleTarget({
    type: 'page',
    url: 'devtools://devtools/bundled/inspector.html',
    title: 'DevTools',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/2',
  }), false);
  assert.equal(cdp.isEligibleTarget({
    type: 'page',
    url: 'plugin://obsidian-prism/',
    title: 'Plugin',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/3',
  }), false);

  const expr = cdp.buildInjectExpression({ soundAlerts: true, soundVolume: 0.7, groupBadges: true });
  // Ensure generated bundle parses cleanly as JavaScript without syntax errors
  assert.doesNotThrow(() => new Function(expr));
  assert.doesNotThrow(() => new Function(cdp.buildUpdateExpression({ soundAlerts: false })));
  assert.doesNotThrow(() => new Function(cdp.buildTeardownExpression()));
});

test('createCompanionManager attaches via CDP, relays sound/status events, and syncs live config', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cdp-mgr-'));
  const portFile = path.join(dir, 'DevToolsActivePort');
  fs.writeFileSync(portFile, '59123\n/devtools/browser/mock\n');

  const sentMethods = [];
  let activeWs = null;

  class MockWebSocket extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      activeWs = this;
      queueMicrotask(() => this.emit('open'));
    }
    addEventListener(ev, fn, opts) {
      if (opts?.once) this.once(ev, fn);
      else this.on(ev, fn);
    }
    send(raw) {
      const msg = JSON.parse(raw);
      sentMethods.push(msg.method);
      let result = {};
      if (msg.method === 'Runtime.evaluate') {
        const expr = msg.params?.expression || '';
        result = {
          result: {
            value: expr.includes('mountCompanion')
              ? 'ok'
              : expr.includes('updateConfig')
                ? 'updated'
                : expr.includes('destroy')
                  ? 'destroyed'
                  : 'ok',
          },
        };
      }
      queueMicrotask(() => this.emit('message', { data: JSON.stringify({ id: msg.id, result }) }));
    }
    close() {
      this.emit('close');
    }
  }

  let cfg = { soundAlerts: true, soundVolume: 0.75, groupBadges: true };
  const statuses = [];
  const sounds = [];

  const mgr = cdp.createCompanionManager({
    portFile,
    getConfig: () => cfg,
    onStatus: (s) => statuses.push(s),
    onSound: (e) => sounds.push(e),
    WebSocketCtor: MockWebSocket,
    fetchFn: async () => ({
      ok: true,
      async json() {
        return [{
          id: 'page-1',
          type: 'page',
          url: 'vscode-file://vscode-app/workbench.html',
          title: 'Antigravity',
          webSocketDebuggerUrl: 'ws://127.0.0.1:59123/devtools/page/1',
        }];
      },
    }),
  });

  try {
    const snap = await mgr.syncOnce();
    assert.equal(snap.attached, true);
    assert.equal(snap.pages, 1);
    assert.ok(sentMethods.includes('Runtime.addBinding'));
    assert.ok(sentMethods.includes('Runtime.evaluate'));

    // Simulate Antigravity sending status and sound events back over binding
    activeWs.emit('message', {
      data: JSON.stringify({
        method: 'Runtime.bindingCalled',
        params: {
          name: cdp.EVENT_BINDING,
          payload: JSON.stringify({ type: 'status', counts: { running: 2, question: 1, completed: 3 } }),
        },
      }),
    });
    activeWs.emit('message', {
      data: JSON.stringify({
        method: 'Runtime.bindingCalled',
        params: {
          name: cdp.EVENT_BINDING,
          payload: JSON.stringify({ type: 'sound', kind: 'question', title: 'Approve deploy', playedLocally: false }),
        },
      }),
    });

    assert.equal(sounds.length, 1);
    assert.equal(sounds[0].kind, 'question');
    assert.equal(sounds[0].playedLocally, false);
    assert.deepEqual(statuses[statuses.length - 1].counts, { running: 2, question: 1, completed: 3 });

    // Disable both features -> tears down cleanly
    cfg = { soundAlerts: false, soundVolume: 0.75, groupBadges: false };
    const snapOff = await mgr.pushConfig();
    assert.equal(snapOff.attached, false);
    assert.equal(snapOff.enabled, false);
  } finally {
    mgr.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Config defaults and persists soundAlerts, soundVolume, and groupBadges', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cfg-comp-'));
  try {
    const cfg = new Config(dir);
    assert.equal(cfg.data.soundAlerts, true);
    assert.equal(cfg.data.soundVolume, 0.75);
    assert.equal(cfg.data.groupBadges, true);

    cfg.set({ soundAlerts: false, soundVolume: 0.4, groupBadges: false });
    const reloaded = new Config(dir);
    assert.equal(reloaded.data.soundAlerts, false);
    assert.equal(reloaded.data.soundVolume, 0.4);
    assert.equal(reloaded.data.groupBadges, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createCompanion renders right-side badges on partition headers, project rows, and native rows', () => {
  class MockEl {
    constructor(tag, attrs = {}) {
      this.tagName = tag.toUpperCase();
      this.nodeType = 1;
      this.attrs = { ...attrs };
      this.className = attrs.class || '';
      this.children = [];
      this.parentElement = null;
      this.parentNode = null;
      this.style = {};
      this.hidden = false;
      this.isConnected = true;
      this._text = '';
    }
    get textContent() { return this._text || this.children.map(c => c.textContent).join(''); }
    set textContent(v) { this._text = String(v); if (v === '') this.children = []; }
    get classList() {
      return {
        contains: (c) => this.className.split(/\s+/).includes(c),
      };
    }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    appendChild(child) {
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      child.parentNode = this;
      child.parentElement = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
    matchesSimple(sel) {
      const s = sel.trim();
      if (s.startsWith(':scope > ')) return this.matchesSimple(s.slice(9));
      const classRe = /\.([a-zA-Z0-9_-]+)/g;
      for (const m of s.matchAll(classRe)) {
        if (!this.classList.contains(m[1])) return false;
      }
      const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
      for (const m of s.matchAll(attrRe)) {
        const val = this.getAttribute(m[1]);
        if (val === null) return false;
        if (m[2] !== undefined && val !== m[2]) return false;
      }
      return true;
    }
    querySelectorAll(selector) {
      const sels = selector.split(',').map(x => x.trim()).filter(Boolean);
      const out = [];
      const walk = (node, directOnly) => {
        for (const ch of node.children) {
          if (sels.some(sel => ch.matchesSimple(sel))) out.push(ch);
          if (!directOnly) walk(ch, false);
        }
      };
      walk(this, sels.every(sel => sel.startsWith(':scope > ')));
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  const head = new MockEl('head');
  const body = new MockEl('body');
  const docEl = new MockEl('html', { lang: 'zh-CN' });
  docEl.appendChild(head);
  docEl.appendChild(body);

  // Obsidian Prism partition + project row
  const sec = new MockEl('div', { class: 'ag-prism-part-section', 'data-part-id': 'part-1' });
  const secHead = new MockEl('div', { class: 'ag-prism-part-sec-head' });
  const secActions = new MockEl('div', { class: 'ag-prism-part-sec-actions' });
  secHead.appendChild(secActions);
  const projBox = new MockEl('div', { class: 'ag-prism-part-project', 'data-project-id': 'p1' });
  const projRow = new MockEl('div', { class: 'ag-prism-part-proj-row' });
  const projActions = new MockEl('div', { class: 'ag-prism-part-proj-actions' });
  projRow.appendChild(projActions);
  projBox.appendChild(projRow);
  sec.appendChild(secHead);
  sec.appendChild(projBox);

  // Native sidebar with unpartitioned project p2
  const sidebar = new MockEl('div', { 'data-testid': 'conversation-list-sidebar' });
  const mainHeader = new MockEl('div', { 'data-sidebar-section-drop-id': 'main-section-header' });
  const nativeDrop = new MockEl('div', { 'data-sidebar-section-drop-id': 'p2' });
  const nativeProjHeader = new MockEl('div', { 'data-testid': 'project-header' });
  nativeDrop.appendChild(nativeProjHeader);
  sidebar.appendChild(mainHeader);
  sidebar.appendChild(nativeDrop);

  body.appendChild(sec);
  body.appendChild(sidebar);

  const doc = {
    documentElement: docEl,
    head,
    body,
    hasFocus: () => true,
    createElement: (tag) => new MockEl(tag),
    getElementById: (id) => head.children.find(c => c.id === id) || null,
    querySelector: (s) => docEl.querySelector(s),
    querySelectorAll: (s) => docEl.querySelectorAll(s),
  };

  let storeState = {
    trajectorySummaries: {
      summaries: {
        c1: { projectId: 'p1', status: 'RUNNING', summary: 'Build' },
        c2: { projectId: 'p1', status: 'WAITING_FOR_USER', summary: 'Ask' },
        c3: { projectId: 'p2', status: 'IDLE', annotations: { markedAsUnread: true }, summary: 'Done' },
      },
    },
  };
  const hostStore = { getState: () => storeState, subscribe: () => () => {} };
  const hostServices = {
    core: {
      projectManagementService: {
        projectsStateProvider: {
          getState: () => [{ id: 'p1', name: 'Alpha' }, { id: 'p2', name: 'Beta' }],
        },
      },
    },
  };

  const win = {
    document: doc,
    location: { pathname: '/' },
    navigator: { language: 'zh-CN' },
    __agPrismProjectPartitions: { getState: () => ({ projectToPartition: { p1: 'part-1' } }) },
    requestAnimationFrame: (fn) => { fn(); return 0; },
    cancelAnimationFrame: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
  };

  const comp = runtime.createCompanion({
    win,
    doc,
    hostStore,
    hostServices,
    config: { soundAlerts: true, soundVolume: 0.75, groupBadges: true },
  });

  try {
    // Partition header badge sits right before secActions with sig "1:1:0"
    const secBadge = secHead.children.find(c => c.classList.contains('ag-lch-badges'));
    assert.ok(secBadge, 'partition header should have badges');
    assert.equal(secBadge.getAttribute('data-sig'), '1:1:0');
    assert.equal(secHead.children.indexOf(secBadge) < secHead.children.indexOf(secActions), true);
    // Only non-zero pills rendered (running + question = 2 pills, completed=0 omitted)
    assert.equal(secBadge.children.length, 2);

    // Prism project row p1 badge
    const p1Badge = projRow.children.find(c => c.classList.contains('ag-lch-badges'));
    assert.ok(p1Badge, 'project row p1 should have badges');
    assert.equal(p1Badge.getAttribute('data-sig'), '1:1:0');

    // Native project row p2 badge (completed=1)
    const p2Badge = nativeDrop.children.find(c => c.classList.contains('ag-lch-badges'));
    assert.ok(p2Badge, 'native project row p2 should have badges');
    assert.equal(p2Badge.getAttribute('data-sig'), '0:0:1');
    assert.equal(p2Badge.children.length, 1);

    // Native Projects header shows unpartitioned rollup (0:0:1)
    const mainBadge = mainHeader.children.find(c => c.classList.contains('ag-lch-badges'));
    assert.ok(mainBadge, 'native Projects header should show unpartitioned counts');
    assert.equal(mainBadge.getAttribute('data-sig'), '0:0:1');

    // Turning off groupBadges removes all badges cleanly
    comp.updateConfig({ groupBadges: false });
    assert.equal(docEl.querySelectorAll('.ag-lch-badges').length, 0);
  } finally {
    comp.destroy();
  }
});
