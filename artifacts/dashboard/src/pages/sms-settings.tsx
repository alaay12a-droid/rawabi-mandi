import { useCallback, useEffect, useState } from "react";
import { getDashboardMeQueryKey, useDashboardMe } from "@workspace/api-client-react";
import { apiGet, apiPost, apiPut } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RefreshCw, Send, ShieldCheck, Trash2, Wifi } from "lucide-react";

interface Status {
  confirmedBySend: boolean;
  enabled: boolean;
  hasKey: boolean;
  keySource: "env" | "database" | "none";
  mode: "test" | "live" | "unknown" | "none";
  encryptionReady: boolean;
  problem: string | null;
  lastCheck: { ok: boolean; message: string; at: string } | null;
  limits: { perAdminPerHour: number; perPhonePerHour: number; dailyCap: number };
}
interface LogRow { id: number; createdAt: string; purpose: string; phoneMasked: string | null; status: string; errorCode: string | null; providerRef: string | null }

const PURPOSE_AR: Record<string, string> = { admin_test: "إرسال رمز اختبار", admin_test_check: "فحص رمز اختبار", connection: "فحص الاتصال", settings: "تغيير الإعدادات" };
const STATUS_AR: Record<string, string> = {
  sent: "أُرسل", failed: "فشل", ok: "سليم", verified: "تم التحقق", invalid_code: "رمز خاطئ", expired: "منتهي", too_many_attempts: "محاولات كثيرة",
  canceled: "ملغي", enabled: "تفعيل", disabled: "تعطيل", key_saved: "حفظ المفتاح", key_removed: "حذف المفتاح",
};
const okStatus = (s: string) => ["sent", "ok", "verified", "enabled", "key_saved", "disabled", "key_removed"].includes(s);

export default function SmsSettings() {
  const { toast } = useToast();
  const { data: me, isLoading: meLoading } = useDashboardMe({ query: { retry: false, queryKey: getDashboardMeQueryKey() } });
  const isAdmin = me?.role === "admin";
  const [status, setStatus] = useState<Status | null>(null);
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState("");
  const [phone, setPhone] = useState("");
  const [verificationId, setVerificationId] = useState("");
  const [code, setCode] = useState("");
  const [testResult, setTestResult] = useState("");

  const load = useCallback(async () => {
    try {
      const [s, l] = await Promise.all([
        apiGet<Status>("/dashboard/sms-tawked/settings"),
        apiGet<{ logs: LogRow[] }>("/dashboard/sms-tawked/logs?limit=50"),
      ]);
      setStatus(s); setLogs(l.logs);
    } catch (e) {
      toast({ title: "خطأ", description: e instanceof Error ? e.message : "تعذّر التحميل", variant: "destructive" });
    } finally { setLoading(false); }
  }, [toast]);

  useEffect(() => {
    if (!meLoading && isAdmin) load();
    if (!meLoading && !isAdmin) setLoading(false);
  }, [meLoading, isAdmin, load]);

  const run = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    try { await fn(); } catch (e) {
      toast({ title: "تعذّر التنفيذ", description: e instanceof Error ? e.message : "حدث خطأ", variant: "destructive" });
    } finally { setBusy(""); }
  };

  const saveKey = () => run("key", async () => {
    await apiPut("/dashboard/sms-tawked/settings", { apiKey: apiKey.trim() });
    setApiKey("");
    toast({ title: "تم حفظ المفتاح مشفّراً" });
    await load();
  });
  const removeKey = () => run("clear", async () => {
    await apiPut("/dashboard/sms-tawked/settings", { clearKey: true });
    toast({ title: "تم حذف المفتاح" });
    await load();
  });
  const toggle = (v: boolean) => run("toggle", async () => {
    await apiPut("/dashboard/sms-tawked/settings", { enabled: v });
    await load();
  });
  const check = () => run("check", async () => {
    const r = await apiPost<{ ok: boolean; message: string }>("/dashboard/sms-tawked/check-connection");
    toast({ title: r.ok ? "الاتصال سليم" : "فشل الاتصال", description: r.message, variant: r.ok ? "default" : "destructive" });
    await load();
  });
  const sendTest = () => run("send", async () => {
    setTestResult(""); setCode("");
    const r = await apiPost<{ verificationId: string; message: string }>("/dashboard/sms-tawked/test-send", { phone: phone.trim() });
    setVerificationId(r.verificationId);
    setTestResult(r.message);
    await load();
  });
  const checkCode = () => run("verify", async () => {
    const r = await apiPost<{ verified: boolean; message: string }>("/dashboard/sms-tawked/test-check", { id: verificationId, code: code.trim() });
    setTestResult(r.message);
    if (r.verified) { setVerificationId(""); setCode(""); }
    await load();
  });

  if (meLoading || loading) return <div className="space-y-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-40 w-full" /></div>;
  if (!isAdmin) return <p className="p-6 text-center text-muted-foreground">هذه الصفحة للمشرف فقط.</p>;

  const keyLabel = !status?.hasKey ? "غير مُدخل" : status.keySource === "env" ? "من متغيرات Render" : "محفوظ مشفّراً";
  const modeLabel = status?.mode === "test" ? "تجريبي" : status?.mode === "live" ? "فعلي" : "—";

  return (
    <div className="space-y-6 pb-10">
      <div>
        <h1 className="text-xl font-bold">إعدادات الرسائل النصية والتحقق OTP</h1>
        <p className="mt-1 text-sm text-muted-foreground">إرسال رموز التحقق عبر Tawked. المفتاح يُحفظ في الخادم مشفّراً ولا يظهر هنا بعد الحفظ.</p>
      </div>

      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={status?.hasKey ? "default" : "secondary"}>المفتاح: {keyLabel}</Badge>
            <Badge variant="outline">الوضع: {modeLabel}</Badge>
            <Badge variant={status?.confirmedBySend ? "default" : status?.lastCheck ? (status.lastCheck.ok ? "secondary" : "destructive") : "secondary"}>
              الاتصال: {status?.confirmedBySend ? "مؤكد بإرسال فعلي" : status?.lastCheck ? (status.lastCheck.ok ? "مبدئي (لم يُؤكَّد بإرسال)" : "فشل") : "لم يُفحص"}
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="tawked-enabled" className="text-sm">تفعيل الخدمة</Label>
            <Switch id="tawked-enabled" checked={!!status?.enabled} disabled={busy === "toggle"} onCheckedChange={toggle} />
          </div>
        </div>
        {status?.problem && <p className="text-sm text-destructive">{status.problem}</p>}
        {status?.lastCheck && <p className="text-xs text-muted-foreground">{status.lastCheck.message}</p>}
        <Button variant="outline" size="sm" className="gap-2" onClick={check} disabled={busy === "check" || !status?.hasKey}>
          <Wifi className="h-4 w-4" /> فحص الاتصال
        </Button>
      </section>

      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h2 className="flex items-center gap-2 font-semibold"><ShieldCheck className="h-4 w-4" /> مفتاح Tawked</h2>
        {status?.keySource === "env" ? (
          <p className="text-sm text-muted-foreground">المفتاح مضبوط في متغيرات Render (TAWKED_API_KEY) وله الأولوية. لتغييره عدّل المتغير هناك.</p>
        ) : (
          <>
            {!status?.encryptionReady && (
              <p className="text-sm text-destructive">لا يمكن حفظ المفتاح هنا قبل ضبط SETTINGS_ENCRYPTION_KEY في Render.</p>
            )}
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input type="password" autoComplete="off" dir="ltr" placeholder="tk_live_… أو tk_test_…" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
              <Button onClick={saveKey} disabled={busy === "key" || !apiKey.trim() || !status?.encryptionReady}>حفظ المفتاح</Button>
              {status?.hasKey && <Button variant="outline" className="gap-2" onClick={removeKey} disabled={busy === "clear"}><Trash2 className="h-4 w-4" /> حذف</Button>}
            </div>
          </>
        )}
        <p className="text-xs text-muted-foreground">Tawked يرسل من اسمه الخاص ولا يدعم Sender ID مخصصاً، ويولّد الرمز بنفسه (6 أرقام).</p>
      </section>

      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h2 className="flex items-center gap-2 font-semibold"><ShieldCheck className="h-4 w-4" /> اختبار إرسال رمز</h2>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input dir="ltr" inputMode="tel" placeholder="05XXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Button className="gap-2" onClick={sendTest} disabled={busy === "send" || !phone.trim() || !status?.enabled}><Send className="h-4 w-4" /> إرسال رمز</Button>
        </div>
        {!status?.enabled && <p className="text-xs text-muted-foreground">فعّل الخدمة أولاً.</p>}
        {verificationId && (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input dir="ltr" inputMode="numeric" maxLength={8} placeholder="الرمز الذي وصل للجوال" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
            <Button onClick={checkCode} disabled={busy === "verify" || code.length < 4}>تحقق من الرمز</Button>
          </div>
        )}
        {testResult && <p className="text-sm">{testResult}</p>}
        <p className="text-xs text-muted-foreground">الحدود: {status?.limits.perAdminPerHour} رموز/ساعة لكل مشرف، {status?.limits.perPhonePerHour} لكل رقم، وسقف يومي {status?.limits.dailyCap}. المفتاح التجريبي يرسل فقط إلى الرقم المسجّل في حساب Tawked.</p>
      </section>

      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">سجل العمليات</h2>
          <Button variant="ghost" size="sm" className="gap-2" onClick={() => run("refresh", load)} disabled={busy === "refresh"}><RefreshCw className="h-4 w-4" /> تحديث</Button>
        </div>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow><TableHead>الوقت</TableHead><TableHead>العملية</TableHead><TableHead>الرقم</TableHead><TableHead>الحالة</TableHead><TableHead>سبب الفشل</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {logs.length === 0 && <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground">لا توجد عمليات بعد</TableCell></TableRow>}
              {logs.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="whitespace-nowrap text-xs">{new Date(l.createdAt).toLocaleString("ar-SA")}</TableCell>
                  <TableCell>{PURPOSE_AR[l.purpose] ?? l.purpose}</TableCell>
                  <TableCell dir="ltr" className="text-xs">{l.phoneMasked ?? "—"}</TableCell>
                  <TableCell><Badge variant={okStatus(l.status) ? "default" : "destructive"}>{STATUS_AR[l.status] ?? l.status}</Badge></TableCell>
                  <TableCell className="text-xs" dir="ltr">{l.errorCode ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
    </div>
  );
}
