// تشفير الأسرار المخزّنة في قاعدة البيانات (AES-256-GCM). المفتاح من متغير بيئة، ولا يُحفظ في القاعدة ولا في الكود.
// الصيغة: v1:<iv>:<tag>:<ciphertext> بترميز base64url. أي تعديل في النص المشفّر أو مفتاح خاطئ = فشل فك التشفير (لا قيمة خاطئة).
import crypto from "node:crypto";

/** مفتاح 32 بايت: 64 خانة hex أو base64 يعطي 32 بايت. وإلا null (غير جاهز). */
export function parseEncryptionKey(raw: string | undefined | null): Buffer | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, "hex");
  try { const b = Buffer.from(v, "base64"); if (b.length === 32) return b; } catch { /* ignore */ }
  return null;
}

export function encryptSecret(plain: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), enc.toString("base64url")].join(":");
}

/** يرجع النص الأصلي، أو null إذا كان التشفير تالفاً أو المفتاح خاطئاً. */
export function decryptSecret(blob: string, key: Buffer): string | null {
  try {
    const [v, iv, tag, data] = blob.split(":");
    if (v !== "v1" || !iv || !tag || !data) return null;
    const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
  } catch { return null; }
}
