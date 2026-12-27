// Isolated contract/receipt/native-adapter regression tests. No real network,
// credentials, database writes, or attached printer are used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
function load(relative, dependencies, globals = {}) {
  const filename = path.join(root, relative);
  const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
  });
  const module = { exports: {} };
  vm.runInNewContext(result.outputText, {
    exports: module.exports, module,
    require(name) {
      if (name in dependencies) return dependencies[name];
      if (name === './print-timeout') return load('lib/print-timeout.ts', {}, globals);
      throw new Error(`Unexpected dependency ${name}`);
    },
    console, setTimeout, clearTimeout, URL, AbortController, ...globals,
  }, { filename });
  return module.exports;
}

async function run() {
  const order = {
    id: '41', dailyNumber: 8, customerName: 'عميل اختبار', customerPhone: '0500000000',
    customerAddress: 'عنوان اختبار', orderType: 'delivery', status: 'preparing',
    items: [{ id: 'c1', name: 'مندي', quantity: 2, price: 2200, customization: {
      size: 'نصف', riceType: 'بشاور', selectedOptions: [{ groupName: 'صلصة', choice: 'حار' }],
    } }],
    createdAt: new Date().toISOString(), paymentMethod: 'cash', totalPrice: 4900,
    deliveryFee: 500, discountAmount: 0, notes: 'بدون بصل', driverName: 'مندوب اختبار',
  };
  const settings = {
    storeName: 'روابي المندي', paperWidth: 58, copies: 2,
    customerCopy: true, kitchenCopy: true,
  };
  const receipt = load('lib/receipt.ts', {});
  const orderActions = load('lib/order-actions.ts', {});
  const seen = [{ type: 'order', orderId: order.id }];
  assert.equal(orderActions.needsAcceptance({ ...order, status: 'pending' }, [], []), true);
  assert.equal(orderActions.needsAcceptance({ ...order, status: 'out_for_delivery' }, [], seen), true);
  assert.equal(orderActions.needsAcceptance({ ...order, status: 'out_for_delivery' }, [{ kind: 'accepted', orderId: order.id }], seen), false);
  assert.equal(orderActions.needsAcceptance({ ...order, status: 'cancelled' }, [], seen), false);
  assert.equal(orderActions.needsAcceptance({ ...order, status: 'done' }, [], seen), false);
  const customer = receipt.buildReceipt(order, settings, 'customer');
  const kitchen = receipt.buildReceipt(order, settings, 'kitchen');
  const text = customer.map(line => line.text).join('\n');
  assert(text.includes('49.00 ر.س'));
  assert(text.includes('44.00 ر.س'));
  assert(text.includes('الضريبة غير متاح'));
  assert(text.includes('صلصة: حار'));
  assert(text.includes('مندوب اختبار'));
  assert(!kitchen.some(line => line.text.includes('49.00')));
  assert(receipt.buildReceipt(order, settings, 'customer', 'طلب العميل').some(line => line.text === 'إعادة طباعة'));

  const calls = [];
  const apiModule = load('lib/api.ts', {
    'expo-constants': { default: { expoConfig: { extra: {} } } },
  }, {
    __DEV__: false,
    process: { env: { EXPO_PUBLIC_API_BASE_URL: 'https://terminal.invalid' } },
    fetch: async (url, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : null;
      calls.push({ url, method: options.method ?? 'GET', body });
      let data;
      if (url.endsWith('/api/orders')) data = [{ ...order, id: 41 }];
      else if (url.endsWith('/api/menu') && options.method === 'POST') data = { itemId: 'new-item', name: 'صنف', price: 2200, available: true };
      else if (url.endsWith('/api/menu/new-item')) data = { itemId: 'new-item', name: 'صنف', price: 2200, available: false };
      else if (url.endsWith('/api/menu/c1')) data = {
        itemId: 'c1', name: 'مندي', price: Math.round(body.price * 100),
        sizes: body.sizes.map(size => ({ ...size, price: Math.round(size.price * 100) })),
        available: true,
      };
      else if (url.endsWith('/api/orders/41/assign-driver')) data = { driverId: body.driverId, status: 'assigned' };
      else if (url.endsWith('/api/orders/41/auto-assign-driver')) data = { ok: true, driverId: 9, driverName: 'مندوب' };
      else if (url.includes('/messages/order/')) data = [
        { id: 1, driverId: null, text: 'رسالة العميل' },
        { id: 2, driverId: 9, text: 'محادثة المندوب' },
      ];
      else throw new Error(`Unexpected request ${url}`);
      return { ok: true, text: async () => JSON.stringify(data) };
    },
  });
  assert.equal((await apiModule.api.getAllOrders())[0].id, '41');
  const created = await apiModule.api.createMenuItem({ name: 'صنف', category: 'chicken', price: 22, available: false });
  assert.equal(created.id, 'new-item');
  assert.equal(created.available, false);
  assert.equal(calls.find(call => call.method === 'POST').body.price, 22);
  assert.equal(calls.filter(call => call.method === 'PUT').length, 1);
  assert.equal((await apiModule.api.getMessages('41')).length, 1);
  const updated = await apiModule.api.updateMenuItem('c1', {
    price: 22, sizes: [{ name: 'نصف', price: 22, available: true }],
  });
  assert.equal(updated.price, 2200, 'Existing API converts SAR input to minor units');
  assert.equal(updated.sizes[0].price, 2200);
  await apiModule.api.assignDriver('41', '9');
  const assignmentRequest = calls.find(call => call.url.endsWith('/api/orders/41/assign-driver'));
  assert.equal(assignmentRequest.body.driverId, 9);
  await assert.rejects(apiModule.api.assignDriver('41', 'invalid'), /غير صالح/);
  const autoCall = await apiModule.api.autoAssignDriver('41');
  assert.equal(autoCall.ok, true);
  const autoReq = calls.find(call => call.url.endsWith('/api/orders/41/auto-assign-driver'));
  assert.equal(autoReq.method, 'POST', 'Uses the existing server auto-assign endpoint');

  const saved = [];
  const stateValues = [
    { ...settings, autoPrint: true, keepAwake: true, soundEnabled: true,
      orderSoundId: 'strong', orderSoundUri: null, orderSoundName: null, alertRepeatSec: -1, orderSoundVolume: 1 },
    { events: [], actions: [] }, true, 0, null, false,
  ];
  let stateIndex = 0;
  let refIndex = 0;
  const react = {
    createElement: (type, props) => ({ type, props }),
    createContext: () => ({ Provider: 'Provider' }),
    useCallback: fn => fn,
    useEffect: () => {},
    useState: () => [stateValues[stateIndex++], () => {}],
    useRef: value => ({ current: refIndex++ === 0 ? stateValues[0] : value }),
  };
  const terminal = load('lib/TerminalContext.tsx', {
    react: { __esModule: true, default: react, ...react },
    'react-native': { Alert: { alert() {} }, AppState: {}, ActivityIndicator: 'spinner', Pressable: 'button', Text: 'text', View: 'view' },
    expo: { requireOptionalNativeModule: () => null },
    '@tanstack/react-query': {
      useQueryClient: () => ({}),
      useQuery: () => ({ data: [], isSuccess: true, isError: false, dataUpdatedAt: 1 }),
      focusManager: {},
    },
    './AuthContext': { useAuth: () => ({ user: { id: 1 } }) },
    './api': { api: {} }, './printer': {}, './sound': {}, './order-actions': orderActions,
    './auto-assign': load('lib/auto-assign.ts', {}),
    './work-hours': load('lib/work-hours.ts', {}),
    './print-metrics': load('lib/print-metrics.ts', {}),
    './storage': { saveSettings: async value => saved.push(value) },
  });
  const runtime = terminal.TerminalProvider({ children: null }).props.value;
  await runtime.updateSettings({ autoPrint: false });
  assert.equal(saved.at(-1).autoPrint, false, 'Missing keep-awake module must not block unrelated settings');
  await Promise.all([
    runtime.updateSettings({ soundEnabled: false }),
    runtime.updateSettings({ copies: 3 }),
  ]);
  assert.equal(saved.at(-1).soundEnabled, false);
  assert.equal(saved.at(-1).copies, 3, 'Concurrent settings updates must merge');
  await assert.rejects(runtime.updateSettings({ keepAwake: true }), /غير متوفرة/);

  let committed = 0;
  let qrs = 0;
  let nativeLoads = 0;
  const native = new Proxy({}, { get(_target, name) {
    if (name === 'then') return undefined;
    if (name === 'prepare') return async () => true;
    if (name === 'exitPrinterBuffer') return async commit => { if (commit) committed++; };
    if (name === 'printQRCode') return async () => { qrs++; };
    return async () => {};
  } });
  const printer = load('lib/printer.ts', {
    'react-native': { Platform: { OS: 'android' } },
    './storage': { getSettings: async () => settings },
    './receipt': receipt,
    '@mitsuharu/react-native-sunmi-printer-library': new Proxy(native, { get(target, key) { nativeLoads++; return target[key]; } }),
  });
  assert.equal(nativeLoads, 0, 'Native SDK must not load at module import/startup');
  assert.equal(await printer.printOrder(order), true);
  assert.equal(committed, 0, 'Direct printing must not depend on buffered transaction callbacks');
  assert.equal(qrs, 4);
  assert.equal(await printer.printTest(), true);

  const fastTimers = {
    setTimeout: callback => setTimeout(callback, 0),
    clearTimeout,
  };
  let resolvePrepare;
  let recovering = false;
  let textCalls = 0;
  const stalledNative = new Proxy({}, { get(_target, name) {
    if (name === 'then') return undefined;
    if (name === 'prepare') return () => recovering
      ? Promise.resolve(true) : new Promise(resolve => { resolvePrepare = resolve; });
    if (name === 'enterPrinterBuffer' || name === 'exitPrinterBuffer') {
      return () => { throw new Error('Buffered printing must not be used'); };
    }
    if (name === 'printText') return async () => { textCalls++; };
    return async () => {};
  } });
  const stalledPrinter = load('lib/printer.ts', {
    'react-native': { Platform: { OS: 'android' } },
    './storage': { getSettings: async () => settings },
    './receipt': receipt,
    '@mitsuharu/react-native-sunmi-printer-library': stalledNative,
  }, fastTimers);
  assert.equal(await stalledPrinter.printOrder(order), false, 'A missing native callback must not hold the lock forever');
  assert.match(stalledPrinter.getLastPrinterError(), /الاتصال وتهيئة/);
  assert.match(stalledPrinter.getLastPrinterError(), /مهلة/);
  resolvePrepare(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(textCalls, 0, 'A late callback must not restart a timed-out receipt');
  recovering = true;
  assert.equal(await stalledPrinter.printOrder(order), true, 'The print lock must be released after timeout');
  assert(textCalls > 0);
  assert.equal(await stalledPrinter.printTest(), true, 'Diagnostics must remain usable after a timeout');

  let stallText = true;
  const stalledTextPrinter = load('lib/printer.ts', {
    'react-native': { Platform: { OS: 'android' } },
    './storage': { getSettings: async () => settings },
    './receipt': receipt,
    '@mitsuharu/react-native-sunmi-printer-library': new Proxy(stalledNative, { get(target, name) {
      if (name === 'printText' && stallText) return () => new Promise(() => {});
      return target[name];
    } }),
  }, fastTimers);
  assert.equal(await stalledTextPrinter.printTest(), false);
  assert.match(stalledTextPrinter.getLastPrinterError(), /طباعة سطر/);
  stallText = false;
  assert.equal(await stalledTextPrinter.printTest(), true, 'A stalled print command must also release the lock');

  const unavailable = load('lib/printer.ts', {
    'react-native': { Platform: { OS: 'web' } }, './storage': { getSettings: async () => settings }, './receipt': receipt,
  });
  assert.equal(await unavailable.printOrder(order), false);
  assert(unavailable.getLastPrinterError().includes('Android'));
  // ---- Order-sound engine: new-order detection, repeat, stop, no replay ----
  const engineModule = load('lib/order-alerts.ts', {});
  function makeEngine(initial = []) {
    const log = { plays: 0, stops: 0, saved: [], intervals: [], cleared: 0, stored: [...initial] };
    const timers = [];
    const engine = engineModule.createOrderAlertEngine({
      loadAlerted: async () => [...log.stored],
      saveAlerted: async ids => { log.stored = [...ids]; log.saved.push([...ids]); },
      play: () => { log.plays++; },
      stop: () => { log.stops++; },
      setInterval: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); log.intervals.push(ms); return t; },
      clearInterval: t => { if (t) { t.live = false; log.cleared++; } },
    });
    const tick = () => timers.filter(t => t.live).forEach(t => t.fn());
    return { engine, log, tick, liveTimers: () => timers.filter(t => t.live) };
  }
  const on = { enabled: true, repeatSec: 10 };
  {
    const { engine, log, tick, liveTimers } = makeEngine();
    await engine.sync([], on);
    assert.equal(log.plays, 0, 'No pending orders: silent');
    await engine.sync(['1'], on);
    assert.equal(log.plays, 1, 'New order plays once immediately');
    await engine.sync(['1'], on); await engine.sync(['1'], on); await engine.sync(['1'], on);
    assert.equal(log.plays, 1, 'Repeated 5s polls of the same order must not replay the sound');
    assert.deepEqual(log.intervals, [10000]);
    tick(); tick();
    assert.equal(log.plays, 3, 'Reminder every 10s while the order still waits');
    await engine.sync(['1', '2'], on);
    assert.equal(log.plays, 4, 'A second new order plays immediately');
    assert.equal(liveTimers().length, 1, 'One timer only');
    await engine.sync(['2'], on);
    assert.equal(liveTimers().length, 1, 'Order 1 accepted, order 2 still waits: keep reminding');
    const stopsBefore = log.stops;
    await engine.sync([], on);
    assert.equal(liveTimers().length, 0, 'Accepted/cancelled: repeat timer cleared');
    assert(log.stops > stopsBefore, 'Accepted/cancelled: playing sound stopped');
    tick();
    assert.equal(log.plays, 4, 'Nothing plays after acceptance');
  }
  {
    // App restart: ids announced before the restart are old and stay silent.
    const { engine, log, liveTimers } = makeEngine(['7']);
    await engine.sync(['7'], on);
    assert.equal(log.plays, 0, 'Old (already announced) order must not sound after restart');
    assert.equal(liveTimers().length, 0, 'Old order does not start a reminder loop');
    await engine.sync(['7', '8'], on);
    assert.equal(log.plays, 1, 'A genuinely new order after restart still sounds');
    assert.deepEqual(log.stored.sort(), ['7', '8']);
  }
  {
    const { engine, log, tick, liveTimers } = makeEngine();
    await engine.sync(['3'], { enabled: true, repeatSec: 0 });
    assert.equal(log.plays, 1);
    assert.equal(liveTimers().length, 0, '"Once" mode never schedules a repeat');
    tick();
    assert.equal(log.plays, 1);
    await engine.sync(['3'], { enabled: true, repeatSec: 0 });
    assert.equal(log.plays, 1, '"Once" mode: same order is not replayed');
    await engine.sync(['3', '4'], { enabled: true, repeatSec: 0 });
    assert.equal(log.plays, 2, '"Once" mode: each new order sounds once');
  }
  {
    const { engine, log, tick, liveTimers } = makeEngine();
    await engine.sync(['5'], { enabled: false, repeatSec: 10 });
    assert.equal(log.plays, 0, 'Sound disabled: silent');
    assert.equal(liveTimers().length, 0);
    await engine.sync(['5'], { enabled: true, repeatSec: 20 });
    assert.equal(log.plays, 0, 'Re-enabling does not blast an order that arrived while disabled');
    assert.deepEqual(log.intervals, [20000], 'Reminders resume at the chosen interval');
    tick();
    assert.equal(log.plays, 1);
    await engine.sync(['5'], { enabled: true, repeatSec: 30 });
    assert.deepEqual(log.intervals, [20000, 30000], 'Changing the interval replaces the timer');
    assert.equal(liveTimers().length, 1);
    await engine.sync(['5'], { enabled: false, repeatSec: 30 });
    assert.equal(liveTimers().length, 0, 'Disabling stops reminders');
  }
  {
    const { engine, log } = makeEngine();
    await Promise.all([engine.sync(['9'], on), engine.sync(['9'], on), engine.sync(['9'], on)]);
    assert.equal(log.plays, 1, 'Overlapping polls cannot double-trigger');
  }

  // ---- Playback layer ----
  let plays = 0;
  let stops = 0;
  let removed = 0;
  let audioMode;
  let lockScreenActive = false;
  let lastPlayer;
  let lastSource;
  let soundPlayersCreated = 0;
  let seeks = 0;
  let vibrations = 0;
  const store = { alerted: [] };
  const presets = load('lib/sound-presets.ts', {
    '../assets/audio/alert.wav': 'strong.wav', '../assets/audio/orders/bell.wav': 'bell.wav',
    '../assets/audio/orders/short.wav': 'short.wav', '../assets/audio/orders/long.wav': 'long.wav',
  });
  assert.equal(presets.resolveSoundSource({ orderSoundId: 'bell', orderSoundUri: null }), 'bell.wav');
  assert.equal(presets.resolveSoundSource({ orderSoundId: 'custom', orderSoundUri: 'file:///a.mp3' }).uri, 'file:///a.mp3');
  assert.equal(presets.resolveSoundSource({ orderSoundId: 'custom', orderSoundUri: null }), null);
  assert.equal(presets.resolveSoundSource({ orderSoundId: 'voice', orderSoundUri: null }), null, 'Voice preset stays unavailable until a recording is bundled');
  const sound = load('lib/sound.ts', {
    'react-native': { Vibration: { vibrate() { vibrations++; }, cancel() {} } },
    './storage': {
      getAlertedOrderIds: async () => store.alerted,
      saveAlertedOrderIds: async ids => { store.alerted = ids; },
    },
    './order-alerts': engineModule,
    './sound-presets': presets,
    'expo-audio': {
      setAudioModeAsync: async options => { audioMode = options; },
      createAudioPlayer: source => {
        soundPlayersCreated++; lastSource = source;
        lastPlayer = {
          play: () => { plays++; }, pause: () => { stops++; }, remove: () => { removed++; },
          seekTo: async () => { seeks++; },
          setActiveForLockScreen: active => { lockScreenActive = active; },
        };
        return lastPlayer;
      },
    },
  }, { setInterval: () => 1, clearInterval: () => {} });
  const flush = () => new Promise(resolve => setTimeout(resolve, 5));
  const cfg = { soundEnabled: true, orderSoundId: 'bell', orderSoundUri: null, alertRepeatSec: 10, orderSoundVolume: 0.5 };
  await sound.syncOrderAlerts(['100'], cfg);
  await flush();
  assert.equal(plays, 1);
  assert.equal(lastSource, 'bell.wav', 'The selected sound is the one played');
  assert.equal(lastPlayer.volume, 0.5);
  assert.equal(lastPlayer.loop, false, 'Timed modes: replays are scheduled by the engine, not looped');
  assert.equal(lastPlayer.muted, false);
  assert.equal(audioMode.interruptionMode, 'doNotMix');
  assert.equal(audioMode.shouldPlayInBackground, true);
  assert.equal(audioMode.shouldRouteThroughEarpiece, false);
  assert.equal(lockScreenActive, true);
  assert.equal(vibrations, 1);
  assert.deepEqual(store.alerted, ['100'], 'Announced ids are persisted');
  await sound.syncOrderAlerts(['100'], cfg);
  await flush();
  assert.equal(plays, 1, 'Polling the same order does not replay');
  await sound.syncOrderAlerts(['100', '100b'], cfg);
  await flush();
  assert.equal(plays, 2, 'A reminder/new order on the same sound replays');
  assert.equal(soundPlayersCreated, 1, 'Same sound reuses one player (no churn)');
  assert.equal(seeks, 1, 'Replay rewinds to the start first');
  await sound.syncOrderAlerts(['100', '100b', '101'], { ...cfg, orderSoundId: 'short' });
  await flush();
  assert.equal(lastSource, 'short.wav', 'Choosing a new sound makes it the one used for new orders');
  assert.equal(plays, 3);
  assert(removed >= 1, 'Previous player is released (no overlapping sound objects)');
  await sound.syncOrderAlerts([], cfg);
  await flush();
  assert.equal(lockScreenActive, false);
  const playsBeforeFallback = plays;
  await sound.syncOrderAlerts(['102'], { ...cfg, orderSoundId: 'custom', orderSoundUri: null });
  await flush();
  assert.equal(plays, playsBeforeFallback + 1);
  assert.equal(lastSource, 'strong.wav', 'An unavailable sound falls back to the built-in alert; an order is never silent');
  await sound.syncOrderAlerts(['103'], { ...cfg, alertRepeatSec: -1 });
  await flush();
  assert.equal(lastPlayer.loop, true, 'Continuous mode loops the sound until the order is handled');
  await sound.syncOrderAlerts([], { ...cfg, alertRepeatSec: -1 });
  await flush();
  assert.equal(lockScreenActive, false, 'Accepting stops the continuous alert');
  assert.match(await sound.previewOrderSound({ ...cfg, orderSoundId: 'voice' }) ?? '', /غير متوفر/);
  assert.equal(await sound.previewOrderSound({ ...cfg, soundEnabled: false }), undefined, 'Preview works even when order sound is switched off');
  sound.stopPreview();
  await sound.stopAlert();
  const old = load('lib/storage.ts', {
    '@react-native-async-storage/async-storage': { default: {
      getItem: async key => key === '@app_settings' ? JSON.stringify({ storeName: 'x' }) : null, setItem: async () => {},
    } },
  });
  const merged = await old.getSettings();
  assert.equal(merged.orderSoundId, 'strong', 'Existing installs get the previous alert sound by default');
  assert.equal(merged.alertRepeatSec, -1, 'Default keeps the earlier continuous alert until accepted');
  assert.equal(merged.soundEnabled, true);

  // ---- Automatic driver assignment (after accept / after print) ----
  const autoAssignModule = load('lib/auto-assign.ts', {});
  function makeAssigner(over = {}) {
    const st = {
      cfg: { autoAssignDrivers: true, autoPrint: true }, printed: new Set(), failed: new Set(), paused: false,
      existing: null, result: { ok: true, driverName: 'محمد' }, throwOn: false,
      assignCalls: [], assignmentChecks: 0, notices: [], attempted: [], clock: 0, timers: [],
      ...over,
    };
    const assigner = autoAssignModule.createAutoAssigner({
      settings: () => st.cfg,
      isPrinted: async id => st.printed.has(id),
      printFailed: id => st.failed.has(id),
      printPaused: () => st.paused,
      getAssignment: async () => { st.assignmentChecks++; return st.existing; },
      autoAssign: async id => { st.assignCalls.push(id); if (st.throwOn) throw new Error('offline'); return st.result; },
      loadAttempted: async () => [...st.attempted],
      saveAttempted: async ids => { st.attempted = [...ids]; },
      notify: n => st.notices.push(n),
      now: () => st.clock,
      setInterval: (fn, ms) => { const t = { fn, live: true }; st.timers.push(t); return t; },
      clearInterval: t => { if (t) t.live = false; },
    });
    st.tick = async () => { await assigner.check(); };
    return { assigner, st };
  }
  const delivery = { id: '51', orderType: 'delivery', dailyNumber: 3 };
  {
    // Auto-print ON: wait for the print, then assign exactly once.
    const { assigner, st } = makeAssigner();
    assert.equal(await assigner.enqueue(delivery), true);
    await st.tick(); await st.tick();
    assert.equal(st.assignCalls.length, 0, 'Must not assign before the print succeeded');
    st.printed.add('51');
    await st.tick();
    assert.deepEqual(st.assignCalls, ['51']);
    assert.equal(st.notices[0].kind, 'assigned');
    await st.tick(); await st.tick(); await st.tick();
    assert.equal(st.assignCalls.length, 1, 'Polling/ticks never repeat the assignment');
    assert.equal(await assigner.enqueue(delivery), false, 'Same order is never queued twice');
    assert.equal(st.timers.every(t => !t.live), true, 'Timer stops when nothing is waiting');
  }
  {
    // Auto-print OFF: assign right after accept.
    const { assigner, st } = makeAssigner({ cfg: { autoAssignDrivers: true, autoPrint: false } });
    await assigner.enqueue(delivery);
    await st.tick();
    assert.deepEqual(st.assignCalls, ['51']);
  }
  {
    // Pickup: never. Option off: never.
    const a = makeAssigner();
    assert.equal(await a.assigner.enqueue({ id: '52', orderType: 'pickup' }), false);
    assert.equal(a.st.assignCalls.length, 0);
    const b = makeAssigner({ cfg: { autoAssignDrivers: false, autoPrint: false } });
    assert.equal(await b.assigner.enqueue(delivery), false);
    assert.equal(b.st.assignCalls.length, 0);
  }
  {
    // Existing driver is never changed (no auto-assign call at all).
    const { assigner, st } = makeAssigner({ cfg: { autoAssignDrivers: true, autoPrint: false }, existing: { assignment: { driverId: 4 } } });
    await assigner.enqueue(delivery); await st.tick();
    assert.equal(st.assignCalls.length, 0);
    assert.equal(st.notices.length, 0);
    // Server says already assigned: silent too.
    const c = makeAssigner({ cfg: { autoAssignDrivers: true, autoPrint: false }, result: { ok: true, alreadyAssigned: true } });
    await c.assigner.enqueue(delivery); await c.st.tick();
    assert.equal(c.st.notices.length, 0);
  }
  {
    // Print failed / auto-print paused: no assignment, clear notice.
    const a = makeAssigner();
    await a.assigner.enqueue(delivery);
    a.st.failed.add('51');
    await a.st.tick();
    assert.equal(a.st.assignCalls.length, 0);
    assert.equal(a.st.notices[0].kind, 'print_failed');
    const b = makeAssigner({ paused: true });
    await b.assigner.enqueue(delivery); await b.st.tick();
    assert.equal(b.st.assignCalls.length, 0);
    assert.equal(b.st.notices[0].kind, 'print_failed');
    // A later successful print does not resurrect the dropped assignment.
    b.st.printed.add('51'); await b.st.tick();
    assert.equal(b.st.assignCalls.length, 0);
    // Print never confirmed: times out without assigning.
    const c = makeAssigner();
    await c.assigner.enqueue(delivery);
    c.st.clock = 181000; await c.st.tick();
    assert.equal(c.st.notices[0].kind, 'print_timeout');
    assert.equal(c.st.assignCalls.length, 0);
  }
  {
    // No driver / network error: message shown, no retry loop, manual assignment stays possible.
    const a = makeAssigner({ cfg: { autoAssignDrivers: true, autoPrint: false }, result: { ok: false, error: 'لا يوجد مندوب متاح حاليًا للتعيين التلقائي.' } });
    await a.assigner.enqueue(delivery); await a.st.tick(); await a.st.tick(); await a.st.tick();
    assert.equal(a.st.assignCalls.length, 1, 'No automatic retry');
    assert.equal(a.st.notices[0].kind, 'no_driver');
    const b = makeAssigner({ cfg: { autoAssignDrivers: true, autoPrint: false }, throwOn: true });
    await b.assigner.enqueue(delivery); await b.st.tick();
    assert.equal(b.st.notices[0].kind, 'error');
    assert.equal(b.st.assignCalls.length, 1);
  }
  {
    // Turning the option off while an order waits for its print cancels the assignment.
    const { assigner, st } = makeAssigner();
    await assigner.enqueue(delivery);
    st.cfg = { autoAssignDrivers: false, autoPrint: true };
    st.printed.add('51'); await st.tick();
    assert.equal(st.assignCalls.length, 0);
    // Attempts persist: after a restart the same order is not tried again.
    const again = makeAssigner({ attempted: ['77'], cfg: { autoAssignDrivers: true, autoPrint: false } });
    assert.equal(await again.assigner.enqueue({ id: '77', orderType: 'delivery' }), false);
  }
  const storedDefaults = await load('lib/storage.ts', {
    '@react-native-async-storage/async-storage': { default: { getItem: async () => null, setItem: async () => {} } },
  }).getSettings();
  assert.equal(storedDefaults.autoAssignDrivers, false, 'Automatic assignment is off by default');

  // ---- Work schedule maths (Riyadh = UTC+3, midnight-crossing shifts) ----
  const wh = load('lib/work-hours.ts', {});
  const riyadh = (h, m = 0) => Date.UTC(2026, 0, 4, h - 3, m);   // Sunday 04 Jan 2026, Riyadh clock
  const day = { workHoursEnabled: true, workHoursStart: '09:00', workHoursEnd: '23:00' };
  const night = { workHoursEnabled: true, workHoursStart: '18:00', workHoursEnd: '02:00' };
  assert.equal(wh.isOnDuty(riyadh(3), { ...day, workHoursEnabled: false }), true, 'Disabled schedule: always on duty');
  assert.equal(wh.isOnDuty(riyadh(8, 59), day), false);
  assert.equal(wh.isOnDuty(riyadh(9, 0), day), true, 'Start minute is on duty');
  assert.equal(wh.isOnDuty(riyadh(22, 59), day), true);
  assert.equal(wh.isOnDuty(riyadh(23, 0), day), false, 'End minute is off duty');
  assert.equal(wh.isOnDuty(Date.UTC(2026, 0, 4, 6, 0), day), true, '06:00 UTC is 09:00 Riyadh');
  assert.equal(wh.isOnDuty(riyadh(17, 59), night), false);
  assert.equal(wh.isOnDuty(riyadh(18, 0), night), true);
  assert.equal(wh.isOnDuty(riyadh(23, 59), night), true);
  assert.equal(wh.isOnDuty(riyadh(0, 0), night), true, 'Midnight inside an overnight shift');
  assert.equal(wh.isOnDuty(riyadh(1, 59), night), true);
  assert.equal(wh.isOnDuty(riyadh(2, 0), night), false);
  assert.equal(wh.isOnDuty(riyadh(12, 0), night), false);
  assert.match(wh.validateWorkHours({ ...day, workHoursEnd: '09:00' }), /متطابقين/);
  assert.match(wh.validateWorkHours({ ...day, workHoursStart: '9:00' }), /HH:MM/);
  assert.match(wh.validateWorkHours({ ...day, workHoursEnd: '24:30' }), /HH:MM/);
  assert.equal(wh.validateWorkHours({ ...day, workHoursEnabled: false, workHoursEnd: 'xx' }), null);
  assert.equal(wh.isOnDuty(riyadh(3), { ...day, workHoursEnd: '09:00' }), true, 'Invalid schedule never blocks printing');

  // ---- Session restore: server is the authority, cached profile only bridges outages ----
  const sessionLib = load('lib/session.ts', {});
  const user = { id: 7, username: 'cashier', role: 'cashier', branchIds: [1] };
  const sess = { cached: null, cleared: 0 };
  const mkSession = me => ({
    me, loadCached: async () => sess.cached,
    saveCached: async u => { sess.cached = JSON.parse(JSON.stringify(sessionLib.toCachedProfile(u))); },
    clearCached: async () => { sess.cached = null; sess.cleared++; },
    isUnauthorized: e => e && e.status === 401,
  });
  let result = await sessionLib.restoreSession(mkSession(async () => ({ ...user, password: 'never', token: 'never' })));
  assert.equal(result.status, 'ok');
  assert.equal(Object.keys(sess.cached).sort().join(','), 'branchIds,id,role,username', 'Only non-secret profile fields are stored');
  assert(!JSON.stringify(sess.cached).includes('never'), 'No password/token is ever stored');
  // App restart with the server unreachable (device just booted): stay signed in.
  result = await sessionLib.restoreSession(mkSession(async () => { throw new Error('تعذر الاتصال بالخادم'); }));
  assert.equal(result.status, 'offline'); assert.equal(result.user.username, 'cashier');
  // Server says the session is gone (401): signed out and the cache is wiped.
  result = await sessionLib.restoreSession(mkSession(async () => { const e = new Error('x'); e.status = 401; throw e; }));
  assert.equal(result.status, 'expired'); assert.equal(result.hadCache, true);
  assert.equal(sess.cached, null, '401 clears the cached profile');
  // Fresh install / no cache and offline: no fake login.
  result = await sessionLib.restoreSession(mkSession(async () => { throw new Error('offline'); }));
  assert.equal(result.status, 'offline'); assert.equal(result.user, null);
  const sessionStore = load('lib/session-store.ts', {
    './session': sessionLib,
    'expo-secure-store': { getItemAsync: async () => JSON.stringify({ id: 1, username: 'a', role: 'r', token: 'leak' }) },
  });
  assert.equal((await sessionStore.loadCachedProfile()).token, undefined, 'Unknown stored fields are dropped on load');
  const broken = load('lib/session-store.ts', { './session': sessionLib, 'expo-secure-store': { getItemAsync: async () => '{bad' } });
  assert.equal(await broken.loadCachedProfile(), null, 'Corrupt cache is ignored');

  // ---- Print timing instrumentation (measurement only) ----
  let tick = 1000;
  const metrics = load('lib/print-metrics.ts', {}).createPrintMetrics(() => tick);
  metrics.markAccepted('9');
  tick += 400; const timing = metrics.begin('9');
  timing.lookupStarted(); tick += 120; timing.lookupDone();
  timing.sendStarted(); tick += 2500; timing.finish(true);
  const row = metrics.recent()[0];
  assert.equal([row.waitedForPrintMs, row.lookupMs, row.sendMs, row.totalMs, row.ok].join(','), '400,120,2500,3020,true');

  // ---- Orders list: carry-over only when asked (work schedule on) ----
  {
    const hoursAgo = h => new Date(Date.now() - h * 3600 * 1000).toISOString();
    const rows = [
      { ...order, id: 1, status: 'pending', createdAt: hoursAgo(0) },
      { ...order, id: 2, status: 'pending', createdAt: hoursAgo(30) },
      { ...order, id: 3, status: 'preparing', createdAt: hoursAgo(30) },
      { ...order, id: 4, status: 'done', createdAt: hoursAgo(30) },
      { ...order, id: 5, status: 'pending', createdAt: hoursAgo(50) },
    ];
    const listApi = load('lib/api.ts', { 'expo-constants': { default: { expoConfig: { extra: {} } } } }, {
      __DEV__: false, process: { env: { EXPO_PUBLIC_API_BASE_URL: 'https://terminal.invalid' } },
      fetch: async () => ({ ok: true, text: async () => JSON.stringify(rows) }),
    });
    assert.equal((await listApi.api.getOrders()).map(o => o.id).join(','), '1', 'Default: today only (unchanged)');
    assert.equal((await listApi.api.getOrders({ signal: 1 })).map(o => o.id).join(','), '1', 'react-query context object is ignored');
    const keep = o => o.status === 'pending' || (o.status === 'preparing' && o.id !== '99');
    assert.equal((await listApi.api.getOrders(keep)).map(o => o.id).sort().join(','), '1,2,3',
      'Carry-over keeps unfinished older orders within 36h; finished or too-old ones stay hidden');
  }
  const missingNativePrinter = load('lib/printer.ts', {
    'react-native': { Platform: { OS: 'android' } },
    './storage': { getSettings: async () => settings },
    './receipt': receipt,
    console: { error() {} },
  });
  assert.equal(missingNativePrinter.getLastPrinterError(), null, 'Loading the app must not load the native printer');
  assert.equal(await missingNativePrinter.printTest(), false);
  assert.match(missingNativePrinter.getLastPrinterError(), /يمكنك استخدام التطبيق دون طباعة/);

  let registeredFallback;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), {
    require(name) {
      if (name === 'react') return { createElement: (component, props) => ({ component, props }) };
      if (name === 'expo') return { registerRootComponent: component => { registeredFallback = component; } };
      if (name === 'expo-router/entry') throw new Error('Simulated startup import failure');
      if (name === './components/StartupErrorScreen') return { StartupErrorScreen: 'safe-native-error-screen' };
      throw new Error('Unexpected bootstrap dependency');
    },
    Error, console: { error() {} },
  });
  assert.equal(registeredFallback().component, 'safe-native-error-screen');
  assert.match(registeredFallback().props.error.message, /Simulated startup import failure/);
  await require('./test-print-recovery.cjs')();
  console.log('PASS: terminal contracts, receipts, order-sound alerts, auto-assign rules, work schedule, session restore, lazy missing-printer recovery, and startup-import error screen.');
}
const watchdog = setTimeout(() => {
  console.error('FAIL: terminal tests did not finish');
  process.exit(1);
}, 10000);
run().then(() => clearTimeout(watchdog)).catch(error => {
  clearTimeout(watchdog);
  console.error(error);
  process.exit(1);
});
