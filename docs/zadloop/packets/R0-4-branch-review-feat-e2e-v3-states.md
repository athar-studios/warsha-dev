# حزمة مراجعة مستقلة — الفرع feat/e2e-v3-states

**النطاق:** commits `5ea375a1` .. `3163bd78` (12 commit) على `feat/e2e-v3-states` — النطاق مثبَّت على `3163bd78` (آخر commit عند تدقيق هذه الحزمة؛ commits التوثيق اللاحقة خارجه). نقطة الانطلاق مع `main` عند `4c546cf9`؛ `main` غير ملموسة، لا push، لا publish.
**المراجع:** PROGRESS.md، DECISIONS.md (D-RN-REVIEW-1، D-RN-GUI-DEB-1، D-RN-HEALTH-1756)، scripts/windows-test-checklist.ps1.

## 1. الـ12 commits من 5ea375a1 إلى 3163bd78

| Commit | النوع | محتوى |
|---|---|---|
| `c65ea575` | fix(frame) | الحفاظ على app_mode المختارة في التكوين عند مسار المنزل |
| `44bb40ce` | test(e2e,v3) | تثبيت سلوك حارس وضع الإطار وإصلاحassertions سبيك v3 |
| `35e2683d` | docs | تسجيل إعادة بناء .deb، اختبار GUI hands-on، المراجعة المستقلة وملخص البوابات المتبقية |
| `22a07452` | docs | تسجيل اختبارات الوحدة الكاملة، إعادة بناء .deb من HEAD، قائمة الملفات غير المتعقبة |
| `0128b8f4` | docs | تسجيل تدقيق ما قبل النشر، فحص deb، ملاحظات الإصدار ومسودة PR |
| `403b602b` | docs | تسجيل تدقيق أمني للقراءة فقط، تصنيف المانيفست والملفات غير المتعقبة، قائمة اختبار Windows |
| `ab070034` | docs | تصنيف مرشحي الأسرار، جدول الثغرات الواردة، خطة الترقية |
| `eaaff86b` | docs | مراجعة فشل snapshots البصري (56 فشل / 16 نجاح) + توافق ترقية التبعيات للقراءة فقط |
| `46ee85ce` | docs | تصحيح حجم Payload snapshots (≈2.09 MB)، خطة دفعات المراجعة (56)، ملخص قرار G1/G2/G3 |
| `3df7720c` | docs | إرفاق سكريبت قائمة اختبار Windows + التحقق من روابط وثائق القرار |
| `cbf9959f` | docs | إصلاح OS Guard في سكريبت Windows (PS 5.1 متوافق) + قائمة اختبار GUI اليدوية (3 أوضاع × en/ar) |
| `3163bd78` | docs | توسيع قائمة اختبار GUI (جدول خطوات PASS/FAIL) + إضافة هذه الحزمة R0-4 نفسها (نطاق مثبَّت على 3163bd78) |

## 2. المخاطر (Risks)

1. **56 سnapshot بصري معطل** (stale baselines) في project.spec.ts-snapshots (24) وprojects.spec.ts-snapshots (32) — مجموعات failed/gate/ready/advanced/empty/error × en/ar × 1280x800/390x844. تتطلب G1 (موافقة المالك) لإعادة التجديد؛ بدونها الفرع غير جاهز للإصدار على المحور البصري.
2. **39 ثغرة dependence** (2 low / 24 moderate / 8 high / 5 critical) — 16 حزمة، معظمها تتطلب Major bumps (react-router 6→7، vite 5→6، vitest 2→4، playwright 1.49→1.55، …). تتطلب مراجعة breaking-changes قبل pinning، ثم pnpm audit → 0، ثم typecheck/lint/test green، ثم إعادة بناء deb.
3. **14 ملف معدل غير مـcommitted** (manifests/locks: 0.3.1 → 0.4.1 — Cargo.toml/package.json/tauri.conf.json/gradle) و**68 ملف غير متعقب** (`.agents/`, `.claude/`, `claude-code-verify-*.md`) — جميعها pre-existing، تركت كما هي، غير مشمولة في أي commit على الفرع.

## 3. ما لم يُختبر (Unverified / Untested)

- **Windows:** بناء MSI/NSIS، تثبيت وتشغيل على Windows، مصفوفة GUI (3 modes × en/ar)، E2E غير البصري على Windows — سكريبت `scripts/windows-test-checklist.ps1` جاهز للتنفيذ لاحقًا، لم يُنفذ هنا.
- **النشر (publish):** لا deb 0.4.2، لا MSI/NSIS release، لا tag — يتطلب G3 (بعد G1+G2 + قرار التبعيات).
- **التأثير البصري الفعلي:** لم تُقارن صور الفشل بصرياً؛ refreshing snapshots قد يخفي تراجعات UI حقيقية (ToastProvider aria-label، SettingsNav roving arrows، rendering المسار المنزل).

## 4. بوابات G1/G2/G3 (غير منفذة — Owner-gated)

| Gate | الشرط | الحالة |
|---|---|---|
| G1 Snapshot refresh | موافقة المالك على إعادة توليد 56 baseline بعد مراجعة الدفعات (بدون `--update-snapshots` دون الموافقة) | قيد الانتظار |
| G2 Windows test | تنفيذ سكريبت Windows (build/install/GUI matrix/E2E غير-visual) | قيد الانتظار |
| G3 Merge/publish 0.4.2 | دمج feat/e2e-v3-states → main ونشر release مع deb/msi/nsis؛ يتطلب G1+G2 + قرار التبعيات أولًا | قيد الانتظار |

## 5. توصيات للمراجع الخارجي

1. راجع Diff 14 ملف معدل (version bumps) — تأكد من أنها مقصودة 0.3.1 → 0.4.1 فقط.
2. راجع 56 سnapshot بصري في `apps/desktop/e2e/v3/*-spec.ts-snapshots/` بصرياً قبل أي تجديد.
3. راجع 39 ثغرة في `/tmp/pnpm-audit.log` وقرر نافذة الترقية قبل G3.
4. نفذ `scripts/windows-test-checklist.ps1` على Windows عند توفر البيئة والموافقة.
5. لا تنفذ `--update-snapshots`، لا integrate إلى `main`، لا push، لا publish دون موافقة المالك على G1/G2/G3.

## قيود مسجلة

لا `--update-snapshots`، لا `main`، لا push، لا publish — سارية على كل العمل المنفذ في هذه الدورة.
