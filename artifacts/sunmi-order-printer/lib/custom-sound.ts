// Picking an MP3/WAV from the device and keeping a private copy, so the sound
// still plays after the picker's cache is cleared or the device restarts.
// Native modules load lazily: if one is missing the app still starts.

export interface PickedSound { uri: string; name: string; }

const ALLOWED = /\.(mp3|wav)$/i;
const MAX_BYTES = 5 * 1024 * 1024;

export async function pickCustomSound(): Promise<PickedSound | null> {
  const Picker = await import('expo-document-picker');
  const result = await Picker.getDocumentAsync({
    type: ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/wave'],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets?.length) return null;
  const asset = result.assets[0];
  const looksAudio = ALLOWED.test(asset.name) || /^audio\/(mpeg|mp3|wav|x-wav|wave)$/i.test(asset.mimeType ?? '');
  if (!looksAudio) throw new Error('اختر ملف MP3 أو WAV فقط');
  if (asset.size && asset.size > MAX_BYTES) throw new Error('حجم الملف كبير؛ الحد الأقصى 5 ميغابايت');

  const FS = await import('expo-file-system');
  const dir = new FS.Directory(FS.Paths.document, 'order-sounds');
  dir.create({ idempotent: true, intermediates: true });
  const ext = /\.wav$/i.test(asset.name) ? 'wav' : 'mp3';
  // A new file name per pick: the previous sound stays valid until the new one is saved.
  const dest = new FS.File(dir, `order-sound-${Date.now()}.${ext}`);
  await new FS.File(asset.uri).copy(dest);
  return { uri: dest.uri, name: asset.name };
}

/** Removes a previously stored custom sound copy (best effort). */
export async function deleteCustomSound(uri: string | null): Promise<void> {
  if (!uri) return;
  try {
    const FS = await import('expo-file-system');
    const file = new FS.File(uri);
    if (file.exists) file.delete();
  } catch {}
}
