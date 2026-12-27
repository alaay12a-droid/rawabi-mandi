import React, { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, Switch, View } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { useTerminal } from '../../lib/TerminalContext';
import type { Settings } from '../../lib/types';
import { useColors } from '../../hooks/useColors';
import { Btn, Card, Chip, errMsg, Field, INK, Notice, ROW, Screen, Txt } from '../../components/ui';
import { PRESETS } from '../../lib/sound-presets';
import { previewOrderSound, stopPreview } from '../../lib/sound';
import { deleteCustomSound, pickCustomSound, type PickedSound } from '../../lib/custom-sound';

export default function SettingsScreen() {
  const c = useColors();
  const { settings, updateSettings } = useTerminal();
  const [store, setStore] = useState(settings.storeName);
  const [phone, setPhone] = useState(settings.supportPhone);
  useEffect(() => { setStore(settings.storeName); setPhone(settings.supportPhone); }, [settings.storeName, settings.supportPhone]);
  const [hStart, setHStart] = useState(settings.workHoursStart);
  const [hEnd, setHEnd] = useState(settings.workHoursEnd);
  useEffect(() => { setHStart(settings.workHoursStart); setHEnd(settings.workHoursEnd); }, [settings.workHoursStart, settings.workHoursEnd]);
  const [draft, setDraft] = useState<PickedSound | null>(null);
  const draftRef = React.useRef<PickedSound | null>(null);
  draftRef.current = draft;
  // Leaving the screen stops a running preview and drops an unconfirmed picked file.
  useEffect(() => () => { stopPreview(); void deleteCustomSound(draftRef.current?.uri ?? null); }, []);
  const preview = async (over: Partial<Settings>) => {
    const error = await previewOrderSound({ ...settings, ...over });
    if (error) Alert.alert('تعذر تشغيل الصوت', error);
  };
  const choosePreset = (id: Settings['orderSoundId']) => {
    const old = settings.orderSoundId === 'custom' ? settings.orderSoundUri : null;
    void set({ orderSoundId: id }).then(() => deleteCustomSound(old));
  };
  const pickFile = async () => {
    try {
      const picked = await pickCustomSound();
      if (!picked) return;
      await deleteCustomSound(draft?.uri ?? null);
      setDraft(picked);
    } catch (e) { Alert.alert('تعذر اختيار الملف', errMsg(e)); }
  };
  const approveDraft = async () => {
    if (!draft) return;
    const oldUri = settings.orderSoundUri;
    try {
      await updateSettings({ orderSoundId: 'custom', orderSoundUri: draft.uri, orderSoundName: draft.name });
      setDraft(null);
      await deleteCustomSound(oldUri);
    } catch (e) { Alert.alert('تعذر حفظ الصوت', errMsg(e)); }
  };
  const cancelDraft = () => { stopPreview(); void deleteCustomSound(draft?.uri ?? null); setDraft(null); };
  const set = (p: Partial<Settings>) => updateSettings(p).catch((e) => Alert.alert('تعذر حفظ الإعداد', errMsg(e)));
  const Row = ({ k, label, hint }: { k: 'soundEnabled' | 'autoAssignDrivers' | 'workHoursEnabled' | 'autoPrint' | 'kitchenCopy' | 'customerCopy' | 'keepAwake'; label: string; hint?: string }) => (
    <View style={{ flexDirection: ROW, alignItems: 'center', gap: 12, minHeight: 54 }}>
      <View style={{ flex: 1 }}><Txt style={{ fontFamily: 'Inter_600SemiBold' }}>{label}</Txt>{hint ? <Txt muted style={{ fontSize: 13 }}>{hint}</Txt> : null}</View>
      <Switch value={settings[k]} onValueChange={(v) => void set({ [k]: v })} trackColor={{ true: c.success, false: c.muted }} />
    </View>
  );
  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 12, gap: 12 }} keyboardShouldPersistTaps="handled">
        <Notice text="كل هذه الإعدادات محلية على هذا الجهاز فقط ولا تغيّر إعدادات الخادم أو الإسناد التلقائي." />
        <Card>
          <Txt style={{ fontFamily: 'Inter_700Bold', fontSize: 17 }}>التنبيهات</Txt>
          <Notice text="يعمل التنبيه أثناء فتح التطبيق وعند وجوده في الخلفية ما دام التطبيق شغالًا؛ ارفع صوت الوسائط من أزرار جهاز Sunmi." />
          <Row k="keepAwake" label="إبقاء الشاشة مضاءة" hint="يساعد على وصول الطلبات لأن التطبيق لا يعمل في الخلفية" />
        </Card>
        <Card>
          <Txt style={{ fontFamily: 'Inter_700Bold', fontSize: 17 }}>دوام الطابعة</Txt>
          <Row k="workHoursEnabled" label="تفعيل جدول الدوام"
            hint="خارج الدوام يستمر استقبال الطلبات والتنبيه بها، لكن تتوقف الطباعة التلقائية والتعيين التلقائي للمندوب. تُعالج الطلبات (مرة واحدة لكل طلب) عند عودة الدوام. عند الإيقاف يعمل التطبيق كما هو." />
          <View style={{ flexDirection: ROW, gap: 10 }}>
            <View style={{ flex: 1 }}><Field label="بداية الدوام" value={hStart} onChangeText={setHStart} placeholder="09:00" keyboardType="numbers-and-punctuation" maxLength={5} style={{ textAlign: 'center' }} /></View>
            <View style={{ flex: 1 }}><Field label="نهاية الدوام" value={hEnd} onChangeText={setHEnd} placeholder="23:00" keyboardType="numbers-and-punctuation" maxLength={5} style={{ textAlign: 'center' }} /></View>
          </View>
          <Txt muted style={{ fontSize: 13 }}>بتوقيت الرياض، نظام 24 ساعة. للدوام الذي يتجاوز منتصف الليل اجعل النهاية أصغر من البداية (مثل 18:00 إلى 02:00).</Txt>
          <Btn tone="soft" icon="save" label="حفظ أوقات الدوام" onPress={() => void set({ workHoursStart: hStart.trim(), workHoursEnd: hEnd.trim() })} />
          <Notice text="هذا جدول خاص بالطابعة فقط. جدول «ساعات العمل» في القائمة هو جدول الخادم الذي يفتح ويغلق الطلب للعملاء ولا يتحكم بالطباعة." />
        </Card>
        <Card>
          <Txt style={{ fontFamily: 'Inter_700Bold', fontSize: 17 }}>المندوبون</Txt>
          <Row k="autoAssignDrivers" label="تعيين المندوب تلقائياً"
            hint="عند قبول طلب توصيل من هذا التطبيق يُعيَّن أقرب مندوب متاح ومتصل، بعد نجاح الطباعة التلقائية إن كانت مفعّلة. لا يشمل الاستلام، ولا يغيّر مندوباً معيّناً. عند الإيقاف يبقى التعيين يدوياً." />
        </Card>
        <Card>
          <Txt style={{ fontFamily: 'Inter_700Bold', fontSize: 17 }}>أصوات الطلبات</Txt>
          <Row k="soundEnabled" label="تفعيل صوت الطلبات الجديدة" hint="عند الإلغاء لا يُشغَّل أي صوت، ولا تتأثر الطباعة." />
          <Txt style={{ fontFamily: 'Inter_600SemiBold' }}>الصوت المعتمد</Txt>
          {PRESETS.filter(p => p.source !== null).map((p) => (
            <View key={p.id} style={{ flexDirection: ROW, alignItems: 'center', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Chip label={p.label} active={settings.orderSoundId === p.id} onPress={() => choosePreset(p.id)} />
              </View>
              <Pressable accessibilityLabel={`استمع إلى ${p.label}`} onPress={() => void preview({ orderSoundId: p.id })}
                style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: c.muted, alignItems: 'center', justifyContent: 'center' }}>
                <MaterialIcons name="play-arrow" size={26} color={INK} />
              </Pressable>
            </View>
          ))}
          {PRESETS.some(p => p.source === null) ? (
            <Txt muted style={{ fontSize: 13 }}>صوت «لديك طلب جديد» يحتاج ملف التسجيل العربي ولم يُضف بعد؛ يمكنك اختيار تسجيلك بنفسك من «ملف من الجهاز».</Txt>
          ) : null}
          <View style={{ flexDirection: ROW, alignItems: 'center', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Chip label={settings.orderSoundId === 'custom' && settings.orderSoundName ? `ملفي: ${settings.orderSoundName}` : 'ملف من الجهاز'}
                active={settings.orderSoundId === 'custom'}
                onPress={() => { if (settings.orderSoundId !== 'custom') void pickFile(); }} />
            </View>
            {settings.orderSoundId === 'custom' ? (
              <Pressable accessibilityLabel="استمع إلى ملفك" onPress={() => void preview({})}
                style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: c.muted, alignItems: 'center', justifyContent: 'center' }}>
                <MaterialIcons name="play-arrow" size={26} color={INK} />
              </Pressable>
            ) : null}
          </View>
          <Btn tone="soft" icon="folder-open" label="اختيار ملف MP3 أو WAV" onPress={() => void pickFile()} />
          {draft ? (
            <View style={{ gap: 8 }}>
              <Notice text={`الملف المختار: ${draft.name}. جرّبه ثم اعتمده ليصبح صوت الطلبات الجديدة.`} />
              <View style={{ flexDirection: ROW, gap: 8 }}>
                <Btn tone="ghost" icon="play-arrow" label="تجربة" onPress={() => void preview({ orderSoundId: 'custom', orderSoundUri: draft.uri })} style={{ flex: 1 }} />
                <Btn tone="success" icon="check" label="اعتماد" onPress={() => void approveDraft()} style={{ flex: 1 }} />
                <Btn tone="ghost" icon="close" label="إلغاء" onPress={cancelDraft} style={{ flex: 1 }} />
              </View>
            </View>
          ) : null}
          <Txt style={{ fontFamily: 'Inter_600SemiBold' }}>مستوى الصوت (ضمن صوت الجهاز)</Txt>
          <View style={{ flexDirection: ROW, gap: 8, flexWrap: 'wrap' }}>
            {[0.25, 0.5, 0.75, 1].map((v) => <Chip key={v} label={`${v * 100}%`} active={settings.orderSoundVolume === v} onPress={() => void set({ orderSoundVolume: v })} />)}
          </View>
          <Txt style={{ fontFamily: 'Inter_600SemiBold' }}>تكرار التنبيه حتى قبول الطلب أو رفضه</Txt>
          <View style={{ flexDirection: ROW, gap: 8, flexWrap: 'wrap' }}>
            {([[-1, 'متواصل حتى القبول'], [0, 'مرة واحدة'], [10, 'كل 10 ثوانٍ'], [20, 'كل 20 ثانية'], [30, 'كل 30 ثانية']] as const).map(([v, label]) =>
              <Chip key={v} label={label} active={settings.alertRepeatSec === v} onPress={() => void set({ alertRepeatSec: v })} />)}
          </View>
          <Txt muted style={{ fontSize: 13 }}>الصوت يُشغَّل للطلب الجديد فقط، ولا يتكرر للطلبات التي نُبّه لها سابقًا عند إعادة فتح التطبيق.</Txt>
        </Card>
        <Card>
          <Txt style={{ fontFamily: 'Inter_700Bold', fontSize: 17 }}>الطباعة</Txt>
          <Txt muted style={{ fontSize: 14 }}>الطابعة: Sunmi V3 المدمجة</Txt>
          <Row k="autoPrint" label="طباعة تلقائية للطلبات قيد التحضير" />
          <Row k="kitchenCopy" label="نسخة المطبخ" />
          <Row k="customerCopy" label="نسخة العميل" />
          <Txt style={{ fontFamily: 'Inter_600SemiBold' }}>عرض الورق</Txt>
          <View style={{ flexDirection: ROW, gap: 8 }}>{([58, 80] as const).map((w) => <Chip key={w} label={`${w} مم`} active={settings.paperWidth === w} onPress={() => void set({ paperWidth: w })} />)}</View>
          <Txt style={{ fontFamily: 'Inter_600SemiBold' }}>عدد النسخ</Txt>
          <View style={{ flexDirection: ROW, gap: 8, flexWrap: 'wrap' }}>{[1, 2, 3, 4, 5].map((n) => <Chip key={n} label={`${n}`} active={settings.copies === n} onPress={() => void set({ copies: n })} />)}</View>
        </Card>
        <Card>
          <Txt style={{ fontFamily: 'Inter_700Bold', fontSize: 17 }}>المتجر</Txt>
          <Field label="اسم المتجر على الإيصال" value={store} onChangeText={setStore} />
          <Field label="رقم الدعم (يستخدم في زري الاتصال وواتساب)" value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="+9665XXXXXXXX" style={{ textAlign: 'left', writingDirection: 'ltr' }} />
          <Btn tone="soft" icon="save" label="حفظ بيانات المتجر" onPress={() => void set({ storeName: store.trim(), supportPhone: phone.trim() })} />
        </Card>
        <Card>
          <Txt style={{ fontFamily: 'Inter_700Bold', fontSize: 17 }}>اللغة</Txt>
          <Txt muted>العربية هي لغة التطبيق. الإنجليزية غير متوفرة بشكل كامل حاليا، لذلك لا يوجد مفتاح تبديل يعرض ترجمة ناقصة.</Txt>
        </Card>
      </ScrollView>
    </Screen>
  );
}
