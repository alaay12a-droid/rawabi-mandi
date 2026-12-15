#!/usr/bin/env bash
# شغّله في Codespace (فيه إنترنت). لا يلمس أي قاعدة حقيقية. لا تضع DATABASE_URL الحقيقي في البيئة.
set -e
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm --filter @workspace/dashboard run build
(cd artifacts/api-server && npx tsx --test scripts/test-tawked.mts scripts/test-account-recovery.mts)
echo "تم: التثبيت + الفحص + بناء الداشبورد + الاختبارات. بعدها افتح الداشبورد وجرّب الصفحات القديمة يدويًا."
