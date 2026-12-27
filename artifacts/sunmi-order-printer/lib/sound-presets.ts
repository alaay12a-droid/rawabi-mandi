import type { Settings } from './types';

export type OrderSoundId = Settings['orderSoundId'];

export interface SoundPreset { id: Exclude<OrderSoundId, 'custom'>; label: string; source: number | null; }

// 'voice' (Arabic «لديك طلب جديد») needs a real recording: no Arabic speech
// engine is available offline. To enable it, add
// assets/audio/orders/new-order-ar.wav and replace null with the require line.
const VOICE_SOURCE: number | null = null; // require('../assets/audio/orders/new-order-ar.wav')

export const PRESETS: SoundPreset[] = [
  { id: 'bell', label: 'جرس مطعم', source: require('../assets/audio/orders/bell.wav') },
  { id: 'strong', label: 'تنبيه قوي', source: require('../assets/audio/alert.wav') },
  { id: 'short', label: 'نغمة قصيرة', source: require('../assets/audio/orders/short.wav') },
  { id: 'long', label: 'نغمة طويلة', source: require('../assets/audio/orders/long.wav') },
  { id: 'voice', label: 'لديك طلب جديد (صوت)', source: VOICE_SOURCE },
];

/** Returns an audio source for the settings, or null when it cannot be played. */
export function resolveSoundSource(s: Pick<Settings, 'orderSoundId' | 'orderSoundUri'>): number | { uri: string } | null {
  if (s.orderSoundId === 'custom') return s.orderSoundUri ? { uri: s.orderSoundUri } : null;
  return PRESETS.find(p => p.id === s.orderSoundId)?.source ?? null;
}
