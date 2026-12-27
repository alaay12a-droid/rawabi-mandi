// Offline failure/recovery tests: no device, network, credentials or database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const fastTimers = { setTimeout: fn => setTimeout(fn, 0), clearTimeout, setInterval, clearInterval };

function load(relative, deps, globals = {}) {
  const filename = path.join(root, relative);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(output, {
    module, exports: module.exports, console: { error() {} },
    setTimeout, clearTimeout, URL, AbortController, Error,
    require(name) {
      if (name === './print-timeout') return load('lib/print-timeout.ts', {}, globals);
      if (name in deps) return deps[name];
      throw Error(`Unexpected import ${name}`);
    }, ...globals,
  }, { filename });
  return module.exports;
}

const order = {
  id: '101', dailyNumber: 1, orderType: 'delivery', status: 'preparing',
  items: [], createdAt: '2026-01-01T00:00:00Z',
};
function terminal({ assignment = async () => null, record = async () => {}, send = async () => true, settings = {}, orders = null, now = null, apiExtra = {} } = {}) {
  const effects = [];
  const printed = [];
  const kv = { deferred: [], attempts: [] };
  const state = [
    { autoPrint: true, copies: 1, kitchenCopy: true, customerCopy: true, ...settings },
    { events: [], actions: [] }, true, 0, null, false,
  ];
  let stateIndex = 0;
  let refIndex = 0;
  const react = {
    createElement: (type, props) => ({ type, props }),
    createContext: () => ({ Provider: 'Provider' }),
    useCallback: fn => fn,
    useEffect: fn => effects.push(fn),
    useRef: value => ({ current: refIndex++ === 0 ? state[0] : value }),
    useState() {
      const index = stateIndex++;
      return [state[index], value => { state[index] = value; }];
    },
  };
  const module = load('lib/TerminalContext.tsx', {
    react: { __esModule: true, default: react, ...react },
    'react-native': {},
    expo: { requireOptionalNativeModule: () => null },
    '@tanstack/react-query': {
      useQueryClient: () => ({ setQueriesData() {}, invalidateQueries: async () => {} }), focusManager: {},
      useQuery: () => ({ data: orders ?? [order, { ...order, id: '102' }], isSuccess: true }),
    },
    './AuthContext': { useAuth: () => ({ user: { id: 1 } }) },
    './api': { api: { getAssignment: assignment, updateOrderStatus: async () => ({}), ...apiExtra } },
    './printer': { printOrder: send, getLastPrinterError: () => 'اختبار فشل اتصال Sunmi', getActivePrintStage: () => null },
    './sound': {}, './order-actions': load('lib/order-actions.ts', {}),
    './auto-assign': load('lib/auto-assign.ts', {}),
    './work-hours': load('lib/work-hours.ts', {}),
    './print-metrics': load('lib/print-metrics.ts', {}),
    './storage': {
      getPrintedOrderIds: async () => [...printed],
      addPrintedOrderId: async id => { await record(id); printed.push(String(id)); },
      saveTerminalHistory: async () => {},
      getDeferredAssignIds: async () => [...kv.deferred], saveDeferredAssignIds: async ids => { kv.deferred = [...ids]; },
      getAutoAssignAttempts: async () => [...kv.attempts], saveAutoAssignAttempts: async ids => { kv.attempts = [...ids]; },
    },
  }, now === null ? fastTimers : { ...fastTimers, Date: class extends Date { static now() { return now.value; } } });
  return { runtime: module.TerminalProvider({ children: null }).props.value, state, effects, printed, kv };
}

async function run() {
  let resolveAssignment;
  const sent = [];
  const lookupStall = terminal({
    assignment: () => new Promise(resolve => { resolveAssignment = resolve; }),
    send: async value => { sent.push(value); return true; },
  });
  await lookupStall.runtime.print(order);
  assert.equal(sent.length, 1, 'A stalled optional driver lookup must not prevent printing');
  resolveAssignment({ driver: { name: 'late result' } });
  await Promise.resolve();
  assert.equal(sent.length, 1, 'Late lookup must not submit another invoice');
  await lookupStall.runtime.print({ ...order, orderType: 'pickup' });
  assert.equal(sent.length, 2, 'Outer lock must release after lookup fallback');

  let stallRecord = true;
  const recording = terminal({ record: () => stallRecord ? new Promise(() => {}) : Promise.resolve() });
  await assert.rejects(recording.runtime.print(order), /أُرسلت الفاتورة.*حفظ سجلها/);
  assert.equal(recording.state[5], true, 'Uncertain history must pause automatic printing');
  stallRecord = false;
  await recording.runtime.print({ ...order, id: '103' });
  assert.equal(recording.state[5], false, 'Successful deliberate manual printing may resume auto printing');

  let attempts = 0;
  const automatic = terminal({ send: async () => { attempts++; return false; } });
  const drain = automatic.effects.find(fn => fn.toString().includes('getPrintedOrderIds'));
  assert(drain, 'Auto-print effect must exist');
  drain();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 1, 'Failure must not immediately start the next queued receipt');
  assert.equal(automatic.state[5], true);
  drain();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 1, 'Polling must not restart auto printing after a fault');

  let clock = 0;
  let advance = 60000;
  class ClockDate extends Date { static now() { return clock; } }
  const native = new Proxy({}, { get(_target, name) {
    if (name === 'then') return undefined;
    if (name === 'prepare') return async () => true;
    return async () => { clock += advance; };
  } });
  const printer = load('lib/printer.ts', {
    'react-native': { Platform: { OS: 'android' } },
    './storage': { getSettings: async () => ({ customerCopy: true, kitchenCopy: false, copies: 1 }) },
    './receipt': { buildReceipt: () => [{ text: 'first' }, { text: 'second' }] },
    '@mitsuharu/react-native-sunmi-printer-library': native,
  }, { ...fastTimers, Date: ClockDate });
  assert.equal(await printer.printOrder(order), false, 'Cumulative command time must have an overall bound');
  assert.match(printer.getLastPrinterError(), /المهلة الكلية/);
  assert.equal(printer.getActivePrintStage(), null);
  advance = 0;
  assert.equal(await printer.printTest(), true, 'The native lock must release after the total deadline');

  // ---- Work schedule: no automatic printing off duty; one safe, ordered catch-up ----
  {
    const t0 = Date.UTC(2026, 0, 4, 15, 0); // 18:00 Riyadh
    const sentIds = [];
    const clockRef = { value: Date.UTC(2026, 0, 4, 1, 0) }; // 04:00 Riyadh: outside 09:00-23:00
    const backlog = [
      { ...order, id: '202', createdAt: '2026-01-04T00:30:00Z' },
      { ...order, id: '201', createdAt: '2026-01-04T00:10:00Z' },
    ];
    const duty = terminal({
      settings: { workHoursEnabled: true, workHoursStart: '09:00', workHoursEnd: '23:00' },
      orders: backlog, now: clockRef, send: async value => { sentIds.push(value.id); return true; },
    });
    const drainEffect = duty.effects.find(fn => fn.toString().includes('getPrintedOrderIds'));
    drainEffect();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sentIds, [], 'Outside work hours nothing is printed automatically');
    assert.equal(duty.state[5], false, 'Being off duty is not a print fault');
    await duty.runtime.print(backlog[0]);
    assert.deepEqual(sentIds, ['202'], 'Manual printing still works off duty');
    duty.printed.length = 0; sentIds.length = 0;
    clockRef.value = t0; // 18:00 Riyadh: on duty
    drainEffect();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sentIds, ['201', '202'], 'On resume: backlog printed oldest first');
    drainEffect();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sentIds, ['201', '202'], 'Polling again never reprints');
    // Schedule disabled: behaves exactly as before, any hour.
    const plain = terminal({ orders: backlog, now: { value: Date.UTC(2026, 0, 4, 1, 0) }, send: async value => { sentIds.push('plain-' + value.id); return true; } });
    plain.effects.find(fn => fn.toString().includes('getPrintedOrderIds'))();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sentIds.slice(2), ['plain-201', 'plain-202'], 'Disabled schedule: unchanged behaviour, oldest first');
    // Overnight shift 18:00-02:00 at 01:00 Riyadh is on duty.
    const night = terminal({
      settings: { workHoursEnabled: true, workHoursStart: '18:00', workHoursEnd: '02:00' },
      orders: [backlog[1]], now: { value: Date.UTC(2026, 0, 3, 22, 0) }, // 01:00 Riyadh
      send: async value => { sentIds.push('night-' + value.id); return true; },
    });
    night.effects.find(fn => fn.toString().includes('getPrintedOrderIds'))();
    await new Promise(resolve => setImmediate(resolve));
    assert(sentIds.includes('night-201'), 'Overnight shift: on duty after midnight');
  }

  // ---- Auto-assign vs work schedule: defer off duty, run on duty, never twice ----
  {
    const calls = [];
    const apiExtra = { autoAssignDriver: async id => { calls.push(id); return { ok: true, driverName: 'م' }; } };
    const delivery = { ...order, id: '301', status: 'pending', orderType: 'delivery' };
    const cfg = { autoPrint: false, autoAssignDrivers: true, workHoursEnabled: true, workHoursStart: '09:00', workHoursEnd: '23:00' };
    const off = terminal({ settings: cfg, apiExtra, now: { value: Date.UTC(2026, 0, 4, 1, 0) } });
    await off.runtime.accept(delivery, 20);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [], 'Off duty: no automatic assignment at accept');
    assert.deepEqual(off.kv.deferred, ['301'], 'Off duty: the order is remembered for when duty resumes');
    const on = terminal({ settings: cfg, apiExtra, now: { value: Date.UTC(2026, 0, 4, 9, 0) } });
    await on.runtime.accept(delivery, 20);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(calls, ['301'], 'On duty: assigned once, after accept');
    await on.runtime.accept(delivery, 20);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(calls, ['301'], 'A second accept of the same order never assigns twice');
    // Deferred order processed when duty resumes (effect), pickup never.
    const resume = terminal({ settings: cfg, apiExtra, now: { value: Date.UTC(2026, 0, 4, 9, 0) },
      orders: [{ ...delivery, id: '302', status: 'preparing' }, { ...delivery, id: '303', status: 'preparing', orderType: 'pickup' }] });
    resume.kv.deferred = ['302', '303', '999'];
    const deferredEffect = resume.effects.find(fn => fn.toString().includes('getDeferredAssignIds'));
    assert(deferredEffect, 'Deferred-assignment effect must exist');
    deferredEffect();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(calls, ['301', '302'], 'Resumed duty: only the delivery order still in preparation is assigned');
    assert.deepEqual(resume.kv.deferred, [], 'Deferred list is cleared after processing');
  }

  const api = load('lib/api.ts', {
    'expo-constants': { default: { expoConfig: { extra: {} } } },
  }, {
    ...fastTimers, __DEV__: false,
    process: { env: { EXPO_PUBLIC_API_BASE_URL: 'https://terminal.invalid' } },
    fetch: async (_url, options) => ({
      ok: true,
      text: () => new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => {
          const error = new Error('aborted body'); error.name = 'AbortError'; reject(error);
        }, { once: true });
      }),
    }),
  });
  await assert.rejects(api.api.getAssignment('101'), /انتهت مهلة الاتصال/, 'Timeout must cover body reception, not only headers');
  console.log('PASS: driver lookup fallback, bounded print-history wait, auto-print fault pause, total native deadline, and stalled response body.');
}
module.exports = run;
if (require.main === module) {
  run().catch(error => { console.error(error); process.exitCode = 1; });
}
