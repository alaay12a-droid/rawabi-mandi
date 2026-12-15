-- Phase 12: سجل عمليات إرسال رموز التحقق (Tawked) من لوحة التحكم. جدول جديد فقط.
-- لا يحتوي رموز تحقق ولا مفاتيح: الرقم مخفي جزئياً، والحالة، ورمز الخطأ، ومعرّف العملية عند المزود.
-- إضافي وآمن للتكرار. شغّله يدوياً مرة واحدة بعد نسخة احتياطية وقبل نشر الكود:
--   pg_dump "$DATABASE_URL" -Fc > backup-before-phase12.dump
-- لا يمس أي جدول موجود.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.app_settings') IS NULL THEN
    RAISE EXCEPTION 'app_settings is missing: this is not the Rawabi database';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS sms_send_log (
  id            SERIAL PRIMARY KEY,
  created_at    TIMESTAMP NOT NULL DEFAULT NOW(),
  purpose       TEXT NOT NULL,
  phone_masked  TEXT,
  status        TEXT NOT NULL,
  error_code    TEXT,
  provider_ref  TEXT,
  actor_user_id INTEGER
);
CREATE INDEX IF NOT EXISTS sms_send_log_created_idx ON sms_send_log (created_at DESC);

COMMIT;

-- ROLLBACK (فقط بموافقة صريحة، وبعد إرجاع الكود):
-- DROP TABLE IF EXISTS sms_send_log;
