import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { focusManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from './AuthContext';
import { getActivePrintStage, getLastPrinterError, printOrder } from './printer';
import { waitForPrintStep } from './print-timeout';
import {
  addPrintedOrderId, getPrintedOrderIds, getSettings, saveSettings,
  getTerminalHistory, saveTerminalHistory, getAutoAssignAttempts, saveAutoAssignAttempts, getDeferredAssignIds, saveDeferredAssignIds, type TerminalHistory,
} from './storage';
import { createAutoAssigner, type AutoAssignNotice } from './auto-assign';
import { isOnDuty, validateWorkHours } from './work-hours';
import { printMetrics } from './print-metrics';
import { syncOrderAlerts, stopAlert } from './sound';
import { needsAcceptance as orderNeedsAcceptance } from './order-actions';
import type { Order, OrderAction, Settings, TerminalEvent } from './types';

interface TerminalValue {
  orders: Order[];
  ordersLoading: boolean;
  ordersError: string | null;
  refreshOrders: () => Promise<void>;
  connected: boolean;
  lastSync: string | null;
  settings: Settings;
  autoPrintPaused: boolean;
  updateSettings: (changes: Partial<Settings>) => Promise<void>;
  events: TerminalEvent[];
  actions: OrderAction[];
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  accept: (order: Order, minutes: number) => Promise<void>;
  reject: (order: Order, reason: string) => Promise<void>;
  setStatus: (order: Order, status: Order['status']) => Promise<void>;
  print: (order: Order, reason?: string) => Promise<void>;
  recordDriverAssignment: (order: Order, driverId: string, name: string) => Promise<void>;
  needsAcceptance: (order: Order) => boolean;
}

const TerminalContext = createContext<TerminalValue | null>(null);
// Driver-name lookups started at accept time, in parallel with the status update,
// so the print does not wait a full network round trip for them (delivery only).
const prefetchedAssignments = new Map<string, { at: number; promise: Promise<Awaited<ReturnType<typeof api.getAssignment>> | null> }>();
const emptyHistory: TerminalHistory = { events: [], actions: [] };
type AwakeModule = { activate: (tag: string) => Promise<void>; deactivate: (tag: string) => Promise<void> };
function awakeModule() {
  return requireOptionalNativeModule<AwakeModule>('ExpoKeepAwake');
}

export function TerminalProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const [settings, setSettings] = useState<Settings | null>(null);
  const settingsRef = useRef<Settings | null>(null);
  const settingsSaveTail = useRef<Promise<void>>(Promise.resolve());
  const [history, setHistory] = useState<TerminalHistory>(emptyHistory);
  const [historyReady, setHistoryReady] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);
  const historyRef = useRef(emptyHistory);
  const saveTail = useRef<Promise<void>>(Promise.resolve());
  const printedLock = useRef(false);
  const printStage = useRef('');
  const [autoPrintPaused, setAutoPrintPaused] = useState(false);
  // Bumped when the work schedule flips between on/off duty so dependent effects re-run.
  const [dutyTick, setDutyTick] = useState(0);
  const autoPrintPausedRef = useRef(false);
  const failedPrints = useRef(new Set<string>());
  const alive = useRef(true);
  const assignerRef = useRef<ReturnType<typeof createAutoAssigner> | null>(null);

  const ordersQuery = useQuery({
    queryKey: ['orders', user?.id], enabled: !!user,
    queryFn: async () => {
      const current = settingsRef.current;
      if (!current?.workHoursEnabled) return api.getOrders();
      // Work schedule on: orders that still need this terminal must not vanish at midnight.
      const printed = new Set(await getPrintedOrderIds().catch(() => [] as string[]));
      return api.getOrders((order: Order) =>
        order.status === 'pending' || (order.status === 'preparing' && !printed.has(String(order.id))));
    },
    refetchInterval: 5000, refetchIntervalInBackground: true, retry: 1,
  });
  const conversationsQuery = useQuery({
    queryKey: ['conversations', user?.id], queryFn: api.getConversations, enabled: !!user,
    refetchInterval: 5000, refetchIntervalInBackground: true, retry: 1,
  });

  useEffect(() => {
    alive.current = true;
    if (!user) return;
    setLocalError(null);
    let cancelled = false;
    void Promise.all([getSettings(), getTerminalHistory(user.id)]).then(([savedSettings, savedHistory]) => {
      if (cancelled) return;
      setSettings(savedSettings);
      settingsRef.current = savedSettings;
      historyRef.current = savedHistory;
      setHistory(savedHistory);
      setHistoryReady(true);
    }).catch(error => {
      if (!cancelled) setLocalError(error instanceof Error ? error.message : 'تعذر تحميل إعدادات الجهاز');
    });
    return () => {
      cancelled = true;
      alive.current = false;
      assignerRef.current?.halt();
      void stopAlert();
    };
  }, [user?.id, loadAttempt]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      focusManager.setFocused(state === 'active');
      if (state === 'active') {
        void client.invalidateQueries({ queryKey: ['orders'] });
        void client.invalidateQueries({ queryKey: ['conversations'] });
      }
    });
    return () => subscription.remove();
  }, [client]);

  const persist = useCallback((next: TerminalHistory) => {
    if (!user) return Promise.reject(new Error('انتهت جلسة التاجر'));
    historyRef.current = next;
    setHistory(next);
    // Serialize snapshots so a slower earlier write cannot overwrite a newer one.
    const task = saveTail.current.catch(() => {}).then(() => saveTerminalHistory(user.id, next));
    saveTail.current = task;
    return task;
  }, [user?.id]);

  const addEvents = useCallback(async (incoming: TerminalEvent[]) => {
    const current = historyRef.current;
    const existing = new Set(current.events.map(event => event.id));
    const fresh = incoming.filter(event => !existing.has(event.id));
    if (!fresh.length) return;
    await persist({ ...current, events: [...fresh, ...current.events].slice(0, 300) });
  }, [persist]);

  useEffect(() => {
    if (!historyReady || !ordersQuery.data) return;
    const events: TerminalEvent[] = ordersQuery.data.flatMap(order => {
      if (!['pending', 'cancelled'].includes(order.status)) return [];
      return [{
        id: `order-${order.id}-${order.status}`,
        type: order.status === 'cancelled' ? 'cancellation' as const : 'order' as const,
        title: order.status === 'cancelled' ? `إلغاء الطلب #${order.dailyNumber}` : `طلب جديد #${order.dailyNumber}`,
        body: `${order.customerName} — ${(order.totalPrice / 100).toFixed(2)} ر.س`,
        orderId: order.id, createdAt: order.createdAt, read: false,
      }];
    });
    void addEvents(events).catch(error => setLocalError(error.message));
  }, [historyReady, ordersQuery.data, addEvents]);

  const messageSeen = useRef(new Map<number, string>());
  useEffect(() => {
    if (!historyReady || !conversationsQuery.data) return;
    const events: TerminalEvent[] = [];
    for (const conversation of conversationsQuery.data) {
      if (conversation.unread > 0 && messageSeen.current.get(conversation.orderId) !== conversation.lastAt) {
        events.push({
          id: `message-${conversation.orderId}-${conversation.lastAt}`, type: 'message',
          title: `رسالة للطلب #${conversation.dailyNumber ?? conversation.orderId}`,
          body: conversation.lastText, orderId: String(conversation.orderId),
          createdAt: conversation.lastAt, read: false,
        });
      }
      messageSeen.current.set(conversation.orderId, conversation.lastAt);
    }
    if (events.length && settings?.soundEnabled) {
      // Message notice is separate from the repeating pending-order alarm.
      void import('expo-haptics').then(haptics => haptics.notificationAsync(haptics.NotificationFeedbackType.Success)).catch(() => {});
    }
    void addEvents(events).catch(error => setLocalError(error.message));
  }, [conversationsQuery.data, historyReady, settings?.soundEnabled, addEvents]);

  const needsAcceptance = (order: Order) => orderNeedsAcceptance(order, history.actions, history.events);
  // New-order sound: the alert engine decides what is new (never announced on
  // this device) and when to repeat; accepting/rejecting/cancelling stops it.
  useEffect(() => {
    if (!historyReady || !ordersQuery.data || !settings) return;
    const pendingIds = ordersQuery.data.filter(needsAcceptance).map(order => String(order.id));
    void syncOrderAlerts(pendingIds, settings).catch(error => {
      console.warn('Order alert sync failed:', error);
    });
  }, [ordersQuery.data, history.actions, history.events, historyReady,
    settings?.soundEnabled, settings?.orderSoundId, settings?.orderSoundUri,
    settings?.alertRepeatSec, settings?.orderSoundVolume]);

  useEffect(() => {
    if (!settings?.keepAwake) return;
    let native: AwakeModule | null = null;
    try {
      native = awakeModule();
      if (!native) throw new Error('ميزة إبقاء الشاشة تعمل غير متوفرة في هذا البناء');
      void native.activate('rawabi-terminal').catch(error => {
        void addEvents([{
          id: 'keep-awake-unavailable', type: 'system', title: 'إبقاء الشاشة نشطة',
          body: error.message, createdAt: new Date().toISOString(), read: false,
        }]).catch(storageError => setLocalError(storageError.message));
      });
    } catch (error) {
      void addEvents([{
        id: 'keep-awake-unavailable', type: 'system', title: 'إبقاء الشاشة نشطة',
        body: error instanceof Error ? error.message : 'تعذر إبقاء الشاشة نشطة',
        createdAt: new Date().toISOString(), read: false,
      }]).catch(storageError => setLocalError(storageError.message));
    }
    return () => { void native?.deactivate('rawabi-terminal').catch(() => {}); };
  }, [settings?.keepAwake, addEvents]);

  const print = useCallback(async (order: Order, reason?: string) => {
    if (printedLock.current) {
      throw new Error(`توجد محاولة طباعة جارية؛ المرحلة الحالية: ${getActivePrintStage() ?? printStage.current}.`);
    }
    printedLock.current = true;
    printStage.current = 'جلب اسم المندوب';
    const timing = printMetrics.begin(String(order.id));
    try {
      let enriched = order;
      if (order.orderType === 'delivery') {
        try {
          timing.lookupStarted();
          const early = prefetchedAssignments.get(String(order.id));
          prefetchedAssignments.delete(String(order.id));
          const assignment = await waitForPrintStep(
            () => (early && Date.now() - early.at < 60000 ? early.promise : api.getAssignment(order.id)),
            3000, 'تعذر جلب اسم المندوب في الوقت المحدد',
          );
          timing.lookupDone();
          enriched = { ...order, driverName: assignment?.driver?.name ?? undefined };
        } catch {
          // Printing must still be possible offline using the order already loaded.
          enriched = order;
        }
      }
      if (!alive.current) return;
      printStage.current = 'إرسال الفاتورة إلى Sunmi';
      timing.sendStarted();
      if (!await printOrder(enriched, reason)) throw new Error(getLastPrinterError() ?? 'تعذرت الطباعة. تحقق من الورق والطابعة');
      printStage.current = 'حفظ سجل الطباعة';
      await waitForPrintStep(
        () => addPrintedOrderId(String(order.id)), 5000,
        'أُرسلت الفاتورة للطابعة لكن تعذر حفظ سجلها في الوقت المحدد. تحقق من الورق ولا تكرر الطباعة تلقائيًا.',
      );
      timing.finish(true);
      failedPrints.current.delete(order.id);
      autoPrintPausedRef.current = false;
      if (alive.current) setAutoPrintPaused(false);
    } catch (error) {
      timing.finish(false);
      failedPrints.current.add(order.id);
      autoPrintPausedRef.current = true;
      if (alive.current) setAutoPrintPaused(true);
      throw error;
    } finally {
      printStage.current = '';
      printedLock.current = false;
    }
  }, []);

  useEffect(() => {
    if (!settings?.autoPrint || !historyReady || !ordersQuery.data || autoPrintPausedRef.current) return;
    // Outside work hours nothing is printed automatically; orders stay unprinted and
    // are handled (once, oldest first) when duty resumes.
    if (!isOnDuty(Date.now(), settings)) return;
    const effectSettings = settings;
    let cancelled = false;
    async function drain() {
      const printed = new Set(await getPrintedOrderIds());
      const pending = (ordersQuery.data ?? [])
        .filter(order => order.status === 'preparing' && !printed.has(String(order.id)) && !failedPrints.current.has(order.id))
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      for (const order of pending) {
        if (cancelled || !alive.current || printedLock.current || autoPrintPausedRef.current) return;
        if (!isOnDuty(Date.now(), settingsRef.current ?? effectSettings)) return;
        try {
          await print(order);
        } catch (error) {
          failedPrints.current.add(order.id);
          autoPrintPausedRef.current = true;
          if (alive.current) setAutoPrintPaused(true);
          const detail = error instanceof Error ? error.message : 'فشلت الطباعة';
          await addEvents([{
            id: `print-error-${order.id}-${Date.now()}`, type: 'system',
            title: `تعذرت طباعة الطلب #${order.dailyNumber}`, body: `${detail}. أوقفت الطباعة التلقائية حتى لا تشغل الطابعة بمحاولات متتالية. افحص الورق والطابعة ثم استخدم الطباعة اليدوية؛ نجاحها يستأنف التلقائية دون إعادة الطلبات التي فشلت.`,
            orderId: order.id, createdAt: new Date().toISOString(), read: false,
          }]);
          return;
        }
      }
    }
    void drain().catch(error => setLocalError(error.message));
    return () => { cancelled = true; };
  }, [ordersQuery.data, settings?.autoPrint, settings?.workHoursEnabled, settings?.workHoursStart, settings?.workHoursEnd,
    dutyTick, historyReady, print, addEvents, autoPrintPaused]);

  // Re-evaluate the schedule while the app runs (flip on/off duty).
  useEffect(() => {
    if (!settings?.workHoursEnabled) return;
    let last = isOnDuty(Date.now(), settings);
    const timer = setInterval(() => {
      const now = isOnDuty(Date.now(), settings);
      if (now !== last) { last = now; setDutyTick(n => n + 1); }
    }, 15000);
    return () => clearInterval(timer);
  }, [settings?.workHoursEnabled, settings?.workHoursStart, settings?.workHoursEnd]);

  // Duty resumed: hand orders deferred by the schedule to the (once-per-order) assigner.
  useEffect(() => {
    if (!settings?.autoAssignDrivers || !historyReady || !ordersQuery.data || !isOnDuty(Date.now(), settings)) return;
    let cancelled = false;
    void (async () => {
      const ids = await getDeferredAssignIds();
      if (!ids.length || cancelled) return;
      for (const id of ids) {
        const order = ordersQuery.data?.find(item => String(item.id) === id);
        // Gone from the list or no longer being prepared: nothing to assign.
        if (order && order.orderType === 'delivery' && order.status === 'preparing') {
          await autoAssigner().enqueue({ id, orderType: order.orderType, dailyNumber: order.dailyNumber });
        }
      }
      if (!cancelled) await saveDeferredAssignIds([]);
    })().catch(() => {});
    return () => { cancelled = true; };
  }, [ordersQuery.data, settings?.autoAssignDrivers, settings?.workHoursEnabled, settings?.workHoursStart,
    settings?.workHoursEnd, dutyTick, historyReady]);

  const updateSettings = (changes: Partial<Settings>): Promise<void> => {
    const task = settingsSaveTail.current.catch(() => {}).then(async () => {
      if (!settingsRef.current) throw new Error('لم يتم تحميل الإعدادات');
      const next = { ...settingsRef.current, ...changes };
      if (!Number.isInteger(next.copies) || next.copies < 1 || next.copies > 5) throw new Error('عدد النسخ من 1 إلى 5');
      if (!next.customerCopy && !next.kitchenCopy) throw new Error('يجب تفعيل نسخة العميل أو المطبخ');
      if (![-1, 0, 10, 20, 30].includes(next.alertRepeatSec)) throw new Error('مدة التكرار غير صالحة');
      if (!(next.orderSoundVolume >= 0.1 && next.orderSoundVolume <= 1)) throw new Error('مستوى الصوت غير صالح');
      if (next.orderSoundId === 'custom' && !next.orderSoundUri) throw new Error('اختر ملفًا صوتيًا أولًا');
      const hoursError = validateWorkHours(next);
      if (hoursError) throw new Error(hoursError);
      if (changes.keepAwake === true && !awakeModule()) throw new Error('ميزة إبقاء الشاشة نشطة غير متوفرة في هذا البناء');
      await saveSettings(next);
      settingsRef.current = next;
      setSettings(next);
    });
    settingsSaveTail.current = task;
    return task;
  };

  const logAction = async (action: OrderAction) => persist({
    ...historyRef.current, actions: [action, ...historyRef.current.actions].slice(0, 500),
  });
  const setStatus = async (order: Order, status: Order['status']) => {
    if (!['pending', 'preparing', 'ready', 'done', 'cancelled'].includes(status)) throw new Error('حالة غير مدعومة من الخادم');
    await api.updateOrderStatus(order.id, status);
    // Reflect the confirmed mutation even if the subsequent refresh goes offline.
    client.setQueriesData<Order[]>({ queryKey: ['orders'] }, previous =>
      previous?.map(item => item.id === order.id ? { ...item, status } : item));
    await Promise.all([
      client.invalidateQueries({ queryKey: ['orders'] }),
      client.invalidateQueries({ queryKey: ['previous-orders'] }),
    ]);
  };
  // Automatic driver assignment: runs once, after accept (and after a successful
  // auto-print when that is on). It never runs from the 5-second poll.
  const reportAutoAssign = (notice: AutoAssignNotice) => {
    const num = notice.order.dailyNumber ?? notice.order.id;
    const texts: Record<AutoAssignNotice['kind'], { title: string; body: string }> = {
      assigned: { title: `تم تعيين المندوب تلقائياً للطلب #${num}`, body: ('driverName' in notice && notice.driverName) ? `المندوب: ${notice.driverName}` : 'تم التعيين.' },
      no_driver: { title: `لا يوجد مندوب متاح للطلب #${num}`, body: 'لم يُعيَّن أي مندوب. عيّن المندوب يدوياً من تفاصيل الطلب.' },
      print_failed: { title: `لم يُعيَّن مندوب للطلب #${num}`, body: 'فشلت الطباعة أو الطباعة التلقائية متوقفة، لذلك لم يُعيَّن مندوب. اطبع الطلب أولاً ثم عيّن المندوب يدوياً.' },
      print_timeout: { title: `لم يُعيَّن مندوب للطلب #${num}`, body: 'لم تُؤكَّد الطباعة خلال المهلة، فلم يُعيَّن مندوب. تحقق من الطابعة ثم عيّن المندوب يدوياً.' },
      error: { title: `تعذر التعيين التلقائي للطلب #${num}`, body: 'تعذر الاتصال بالخادم. عيّن المندوب يدوياً من تفاصيل الطلب.' },
    };
    const text = texts[notice.kind];
    void addEvents([{
      id: `auto-assign-${notice.order.id}-${notice.kind}`, type: 'system', title: text.title, body: text.body,
      orderId: notice.order.id, createdAt: new Date().toISOString(), read: false,
    }]).catch(() => {});
    if (notice.kind === 'assigned') {
      void client.invalidateQueries({ queryKey: ['orders'] });
      void client.invalidateQueries({ queryKey: ['assignment', notice.order.id] });
      void logAction({
        orderId: notice.order.id, kind: 'driver',
        detail: `تعيين تلقائي${notice.driverName ? `: ${notice.driverName}` : ''}`, createdAt: new Date().toISOString(),
      }).catch(() => {});
    } else if (alive.current) {
      Alert.alert(text.title, text.body);
    }
  };
  const autoAssigner = () => {
    assignerRef.current ??= createAutoAssigner({
      settings: () => ({
        autoAssignDrivers: !!settingsRef.current?.autoAssignDrivers,
        autoPrint: !!settingsRef.current?.autoPrint,
      }),
      isPrinted: async id => (await getPrintedOrderIds()).includes(id),
      printFailed: id => failedPrints.current.has(id),
      printPaused: () => autoPrintPausedRef.current,
      getAssignment: id => api.getAssignment(id),
      autoAssign: id => api.autoAssignDriver(id),
      loadAttempted: getAutoAssignAttempts,
      saveAttempted: saveAutoAssignAttempts,
      notify: reportAutoAssign,
      now: () => Date.now(),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: handle => clearInterval(handle as ReturnType<typeof setInterval>),
    });
    return assignerRef.current;
  };
  const accept = async (order: Order, minutes: number) => {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180) throw new Error('مدة التحضير من 1 إلى 180 دقيقة');
    printMetrics.markAccepted(String(order.id));
    if (order.orderType === 'delivery') {
      prefetchedAssignments.set(String(order.id), { at: Date.now(), promise: api.getAssignment(order.id).catch(() => null) });
    }
    await setStatus(order, 'preparing');
    await logAction({ orderId: order.id, kind: 'accepted', detail: `مدة التحضير ${minutes} دقيقة (سجل الجهاز فقط)`, createdAt: new Date().toISOString() });
    // Only delivery orders accepted here; pickup is ignored inside the assigner.
    const cfg = settingsRef.current;
    if (cfg && !isOnDuty(Date.now(), cfg)) {
      // Outside work hours: no automatic assignment now; remembered and handled when duty resumes.
      if (cfg.autoAssignDrivers && order.orderType === 'delivery') {
        void getDeferredAssignIds().then(ids => ids.includes(String(order.id)) ? undefined : saveDeferredAssignIds([...ids, String(order.id)])).catch(() => {});
      }
      return;
    }
    void autoAssigner().enqueue({ id: String(order.id), orderType: order.orderType, dailyNumber: order.dailyNumber })
      .catch(() => {});
  };
  const reject = async (order: Order, reason: string) => {
    if (!reason.trim()) throw new Error('أدخل سبب الرفض');
    await setStatus(order, 'cancelled');
    await logAction({ orderId: order.id, kind: 'rejected', detail: reason.trim(), createdAt: new Date().toISOString() });
  };
  const recordDriverAssignment = async (order: Order, driverId: string, name: string) => {
    await api.assignDriver(order.id, driverId);
    await logAction({ orderId: order.id, kind: 'driver', detail: `تعيين المندوب: ${name}`, createdAt: new Date().toISOString() });
    await client.invalidateQueries({ queryKey: ['assignment', order.id] });
  };
  const markRead = async (id: string) => persist({
    ...historyRef.current, events: historyRef.current.events.map(event => event.id === id ? { ...event, read: true } : event),
  });
  const markAllRead = async () => persist({
    ...historyRef.current, events: historyRef.current.events.map(event => ({ ...event, read: true })),
  });

  // Children need concrete settings; loading failures remain explicit and retryable.
  if (!settings || !historyReady) {
    return <TerminalStartupError message={localError} retry={() => setLoadAttempt(value => value + 1)} />;
  }

  return <TerminalContext.Provider value={{
    orders: ordersQuery.data ?? [], ordersLoading: ordersQuery.isLoading,
    ordersError: ordersQuery.error?.message ?? localError,
    refreshOrders: async () => { await ordersQuery.refetch({ throwOnError: true }); },
    connected: ordersQuery.isSuccess && !ordersQuery.isError,
    lastSync: ordersQuery.dataUpdatedAt ? new Date(ordersQuery.dataUpdatedAt).toISOString() : null,
    settings, updateSettings, autoPrintPaused, events: history.events, actions: history.actions,
    markRead, markAllRead, accept, reject, setStatus, print, recordDriverAssignment, needsAcceptance,
  }}>{children}</TerminalContext.Provider>;
}

// Kept minimal so the data provider does not pull native printer/UI at startup.
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
function TerminalStartupError({ message, retry }: { message: string | null; retry: () => void }) {
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 16 }}>
    {message ? <><Text style={{ textAlign: 'center' }}>{message}</Text><Pressable onPress={retry}><Text>إعادة المحاولة</Text></Pressable></> : <ActivityIndicator />}
  </View>;
}

export function useTerminal() {
  const value = useContext(TerminalContext);
  if (!value) throw new Error('TerminalProvider غير متاح');
  return value;
}
