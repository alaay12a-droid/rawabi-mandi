import { Vibration } from 'react-native';
import { getAlertedOrderIds, saveAlertedOrderIds } from './storage';
import { createOrderAlertEngine } from './order-alerts';
import { PRESETS, resolveSoundSource } from './sound-presets';
import type { Settings } from './types';

type AudioApi = typeof import('expo-audio');
type AudioPlayer = ReturnType<AudioApi['createAudioPlayer']>;
export type SoundSettings = Pick<Settings,
  'soundEnabled' | 'orderSoundId' | 'orderSoundUri' | 'alertRepeatSec' | 'orderSoundVolume'>;

let audioPromise: Promise<AudioApi> | null = null;
const getAudio = (): Promise<AudioApi> => {
  audioPromise ??= import('expo-audio');
  return audioPromise;
};

const FALLBACK = PRESETS.find(p => p.id === 'strong')!.source as number;
const clampVolume = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0.1, v)) : 1);

let alertPlayer: AudioPlayer | null = null;
let alertSourceKey = '';
let previewPlayer: AudioPlayer | null = null;
let currentSettings: SoundSettings | null = null;
let vibrationLoop: ReturnType<typeof setInterval> | null = null;

const stopVibrationLoop = () => { if (vibrationLoop) clearInterval(vibrationLoop); vibrationLoop = null; };
// Continuous mode keeps the earlier behaviour: looping sound plus a pulse every 1.5 s.
const startVibrationLoop = () => {
  if (vibrationLoop) return;
  vibrationLoop = setInterval(() => Vibration.vibrate(300), 1500);
};

function release(player: AudioPlayer | null) {
  if (!player) return;
  try { player.setActiveForLockScreen(false); } catch {}
  try { player.pause(); } catch {}
  try { player.remove(); } catch {}
}

async function start(settings: SoundSettings, kind: 'alert' | 'preview', strict: boolean): Promise<string | undefined> {
  try {
    const Audio = await getAudio();
    await Audio.setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'doNotMix',
      shouldRouteThroughEarpiece: false,
    });
    let source = resolveSoundSource(settings);
    if (source === null) {
      // A real order alert must never go silent because a file is unavailable.
      if (strict) return 'هذا الصوت غير متوفر على الجهاز. اختر صوتًا آخر.';
      source = FALLBACK;
    }
    const key = JSON.stringify(source);
    // Reminders reuse the same player (rewind + play): keeps the Android media
    // session alive for background playback instead of tearing it down each time.
    if (kind === 'alert' && alertPlayer && alertSourceKey === key) {
      alertPlayer.volume = clampVolume(settings.orderSoundVolume);
      const loopNow = settings.alertRepeatSec === -1;
      alertPlayer.loop = loopNow;
      try { await alertPlayer.seekTo(0); } catch {}
      Vibration.vibrate(300);
      if (loopNow) startVibrationLoop(); else stopVibrationLoop();
      alertPlayer.play();
      return undefined;
    }
    // Different sound: replace, never overlap — one sound object per kind.
    if (kind === 'alert') { release(alertPlayer); alertPlayer = null; }
    else { release(previewPlayer); previewPlayer = null; }
    const player = Audio.createAudioPlayer(source, { keepAudioSessionActive: kind === 'alert' });
    player.loop = kind === 'alert' && settings.alertRepeatSec === -1;
    player.volume = clampVolume(settings.orderSoundVolume);
    player.muted = false;
    if (kind === 'alert') {
      alertPlayer = player;
      alertSourceKey = key;
      player.setActiveForLockScreen(true, { title: 'طلب جديد بانتظار القبول', artist: 'چڤن' }, {
        showSeekBackward: false, showSeekForward: false,
      });
      Vibration.vibrate(300);
      if (settings.alertRepeatSec === -1) startVibrationLoop(); else stopVibrationLoop();
    } else {
      previewPlayer = player;
      try {
        player.addListener?.('playbackStatusUpdate', (status: { didJustFinish?: boolean }) => {
          if (status?.didJustFinish && previewPlayer === player) { release(player); previewPlayer = null; }
        });
      } catch {}
    }
    player.play();
    return undefined;
  } catch (e) {
    console.warn('Order sound error:', e);
    return 'تعذر تشغيل الصوت. تحقق من صوت الوسائط على جهاز Sunmi.';
  }
}

const engine = createOrderAlertEngine({
  loadAlerted: getAlertedOrderIds,
  saveAlerted: saveAlertedOrderIds,
  play: () => { if (currentSettings) return start(currentSettings, 'alert', false); },
  stop: () => { release(alertPlayer); alertPlayer = null; alertSourceKey = ''; stopVibrationLoop(); Vibration.cancel(); },
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: handle => clearInterval(handle as ReturnType<typeof setInterval>),
});

/** Called on every poll with the ids of orders still waiting for acceptance. */
export const syncOrderAlerts = (pendingIds: string[], settings: SoundSettings) => {
  currentSettings = settings;
  return engine.sync(pendingIds, { enabled: settings.soundEnabled, repeatSec: settings.alertRepeatSec });
};

/** Stops any alert and its repeat timer (logout / provider unmount). */
export const stopAlert = async () => { await engine.halt(); };

/** Plays the chosen sound once, regardless of the on/off switch. Returns an error message, if any. */
export const previewOrderSound = (settings: SoundSettings) => start(settings, 'preview', true);

export const stopPreview = () => { release(previewPlayer); previewPlayer = null; };
