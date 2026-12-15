#!/usr/bin/env bash
# يختبر phase11 + phase12 على قاعدة محلية مؤقتة فقط (لا يلمس Neon). يحتاج PostgreSQL محلي + psql.
set -euo pipefail
DB=rawabi_mig_test; P="psql -v ON_ERROR_STOP=1 -q -X"
D=$(dirname "$0")/../migrations
dropdb --if-exists $DB; createdb $DB
$P $DB -c "CREATE TABLE app_settings(key text primary key, value text); INSERT INTO app_settings VALUES('sms_otp_enabled','false'); CREATE TABLE dashboard_users(id serial primary key, username text);"
$P $DB -f $D/phase11_*.sql; $P $DB -f $D/phase11_*.sql   # مرتين = idempotent
pg_dump $DB > /tmp/$DB.bak.sql                              # نسخة احتياطية
$P $DB -f $D/phase12_sms_send_log.sql; $P $DB -f $D/phase12_sms_send_log.sql
[ "$($P $DB -tA -c 'select count(*) from app_settings')" = 1 ] && echo "OK: app_settings unchanged"
dropdb --if-exists ${DB}_restore; createdb ${DB}_restore; $P ${DB}_restore -f /tmp/$DB.bak.sql && echo "OK: backup restores"
dropdb $DB; dropdb ${DB}_restore; echo "ALL MIGRATION TESTS PASSED"
