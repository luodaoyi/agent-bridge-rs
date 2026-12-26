/** @type {Record<string, string>} */
export default {
  "doc.title": "جلسات Agent Bridge",
  "doc.description":
    "وحدة تحكم الجلسات المحلية لـ Agent Bridge: إدارة مشرفي Codex / AGY ووكلاء Codex / Pi / OpenCode / AGY / DSH الفرعيين",

  "app.skipToSessions": "الانتقال إلى قائمة الجلسات",
  "app.brand": "AGENT BRIDGE RUNTIME",
  "app.title": "وحدة تحكم المشرف والوكيل الفرعي",
  "app.subtitle":
    "كل جلسة Codex / AGY تعمل كمشرف؛ وجلسات Codex / Pi / OpenCode / AGY / DSH التي تُطلقها تظهر كوكلاء فرعيين. يتم بث مخرجات الطرفية في الوقت الفعلي عبر WebSocket. إغلاق الصفحة لا يُنهي الجلسات الحالية.",
  "app.runtimeVersion": "Runtime v{version}",
  "app.githubTitle": "فتح agent-bridge-rs على GitHub",
  "app.github": "GitHub",

  "connection.initial": "جارٍ الاتصال بالقناة المباشرة",
  "connection.connected": "القناة المباشرة متصلة",
  "connection.disconnected": "انقطع الاتصال بالقناة المباشرة",
  "connection.retrying": "إعادة الاتصال بالقناة المباشرة",
  "connection.reconnect": "إعادة الاتصال",
  "connection.reconnectAria": "إعادة الاتصال يدويًا بالقناة المباشرة",

  "header.expandAll": "توسيع الكل",
  "header.collapseAll": "طي الكل",

  "lang.label": "اللغة",
  "lang.aria": "لغة الواجهة",

  "theme.aria": "سمة الألوان",
  "theme.auto": "تلقائي",
  "theme.light": "فاتح",
  "theme.dark": "داكن",
  "theme.title": "سمة {label}",

  "stats.aria": "إحصاءات الجلسات",
  "stats.owners": "المشرفون",
  "stats.sessions": "الوكلاء الفرعيون",
  "stats.working": "يعمل",
  "stats.waiting": "في الانتظار",
  "stats.done": "مكتمل / خامل",

  "stream.initial": "جارٍ الاتصال بالقناة المباشرة…",
  "stream.retrying": "إعادة الاتصال بالقناة المباشرة…",
  "stream.disconnected": "انقطع الاتصال بالقناة المباشرة، في انتظار إعادة الاتصال…",
  "stream.updated": "تحديث مباشر: {time}",
  "stream.waitingData": "القناة المباشرة متصلة، في انتظار بيانات الجلسات…",
  "stream.pushMode": "الدفع: WebSocket · /api/events",
  "stream.error": "خطأ في القناة المباشرة: {detail} (ستتم إعادة المحاولة تلقائيًا)",

  "connecting.title": "جارٍ الاتصال بالقناة المباشرة",
  "connecting.body":
    "يُجرى إنشاء اتصال WebSocket بـ Runtime المحلي؛ ستُعرض لقطة الجلسات الأولى فورًا.",

  "empty.title": "لا توجد جلسات لوكلاء فرعيين",
  "empty.body":
    "تظهر جلسات Codex / Pi / OpenCode / AGY / DSH التي يبدأها Codex / AGY هنا تلقائيًا كوكلاء فرعيين، وتعرض مخرجات الطرفية وحالة دورة الحياة.",

  "board.aria": "مجموعات المشرفين",

  "update.title": "يتوفر تحديث: v{version}",
  "update.body":
    "إصدار Runtime الحالي هو v{current}. نزّل الثنائي المحلي واستبدله يدويًا، ثم أعد التشغيل لتطبيق التحديث.",
  "update.openRelease": "فتح أحدث Release",
  "update.dismiss": "ذكّرني لاحقًا",

  "error.renderTitle": "خطأ في عرض الصفحة",
  "error.reload": "إعادة التحميل",
  "error.unknown": "خطأ غير معروف",
  "error.timeout": "انتهت مهلة الطلب؛ تتم إعادة المحاولة تلقائيًا",
  "error.brand": "AGENT BRIDGE",

  "activity.working": "يعمل",
  "activity.waiting": "في الانتظار",
  "activity.done": "مكتمل",
  "activity.stopped": "منتهٍ",
  "activity.unknown": "غير معروف",

  "client.unmanaged": "غير متتبَّع",
  "client.connected": "المشرف متصل",
  "client.disconnected": "المشرف غير متصل",
  "client.orphaned": "بانتظار التنظيف التلقائي",
  "client.closing": "جارٍ التنظيف",
  "client.unknown": "غير معروف",

  "lifecycle.unmanaged": "غير مُدار",
  "lifecycle.connected": "المشرف متصل",
  "lifecycle.disconnected": "المشرف غير متصل",
  "lifecycle.orphaned": "عدّاد التنظيف",
  "lifecycle.closing": "جارٍ التنظيف",
  "lifecycle.unknown": "غير معروف",

  "badge.phase": "مرحلة PTY: {phase}",

  "group.supervisor": "المشرف",
  "group.unowned": "محادثة مضيف بلا تسمية",
  "group.subagentCount": "{n} وكلاء فرعيون",
  "group.closeAll": "إغلاق جميع الوكلاء الفرعيين لهذا المشرف",
  "group.closeAllAria":
    "إغلاق جميع الوكلاء الفرعيين تحت المشرف {owner}",
  "group.summary.working": "{n} يعمل",
  "group.summary.waiting": "{n} في الانتظار",
  "group.summary.done": "{n} مكتمل/خامل",
  "group.summary.sep": " · ",
  "group.summary.none": "لا توجد حالة",
  "group.idPrefix": "id {id}",

  "session.subagent": "وكيل فرعي",
  "session.close": "إغلاق الجلسة",
  "session.closeAria": "إغلاق الوكيل الفرعي {id}",
  "session.waitingCollapsed": "في الانتظار: {reason}",
  "session.waitingNote": "في انتظار المشرف: {reason}",
  "session.meta.id": "معرّف الجلسة",
  "session.meta.pid": "العملية",
  "session.meta.pidValue": "PID {pid}",
  "session.meta.updated": "آخر تحديث",
  "session.meta.client": "اتصال المشرف",
  "session.meta.autoClose": "عدّاد التنظيف التلقائي",
  "session.meta.hook": "أحدث Hook",
  "session.meta.tool": "الأداة الحالية",
  "session.meta.cwd": "دليل العمل",
  "session.terminalAria": "طرفية الوكيل الفرعي {title}",

  "session.lifecycle.disconnectedTitle": "المشرف غير متصل — الإغلاق لم يبدأ بعد",
  "session.lifecycle.disconnectedBody":
    "مراحل Running أو Waiting لا تُغلق تلقائيًا أبدًا. تبدأ فترة السماح فقط بعد مرحلة Idle آمنة أو مرحلة نهائية.",
  "session.lifecycle.orphanedTitle": "عدّاد الإغلاق التلقائي",
  "session.lifecycle.orphanedCountdown": "مؤهل للتنظيف خلال {remaining}",
  "session.lifecycle.orphanedCountdownDue":
    "تجاوز موعد الأهلية — في انتظار تنظيف Runtime",
  "session.lifecycle.orphanedAt":
    "موعد أهلية التنظيف المحلي {at}؛ ينظّف Runtime بعد ذلك بفترة قصيرة",
  "session.lifecycle.orphanedNoDeadline":
    "يتيم؛ لم يُبلغ Runtime عن موعد أهلية للتنظيف.",
  "session.lifecycle.closingTitle": "جارٍ إغلاق الجلسة",
  "session.lifecycle.closingBody":
    "تُغلق هذه الجلسة المُدارة الآن.",
  "session.lifecycle.collapsedOrphaned": "مؤهل للتنظيف خلال {remaining}",
  "session.lifecycle.collapsedOrphanedDue": "في انتظار تنظيف Runtime",
  "session.lifecycle.collapsedOrphanedUnknown": "يتيم — الإغلاق التلقائي معلّق",
  "session.lifecycle.collapsedClosing": "جارٍ الإغلاق الآن",

  "terminal.header": "الطرفية · قراءة فقط مباشرة",
  "terminal.headerInteractive": "الطرفية · انقر للتنشيط",
  "terminal.headerActive": "الطرفية · نشطة",
  "terminal.aria": "طرفية {id}",
  "terminal.resizeAria": "تغيير ارتفاع الطرفية",
  "terminal.resizeTitle": "اسحب لتغيير ارتفاع الطرفية",
  "terminal.resizeHint": "استخدم مفاتيح الأسهم لتغيير الحجم؛ Enter يعيد الارتفاع الافتراضي",
  "terminal.resizeValue": "{height} بكسل",

  "interactive.label": "لوحة المفاتيح والفأرة",
  "interactive.on": "تشغيل",
  "interactive.off": "إيقاف",
  "interactive.aria": "تشغيل أو إيقاف التفاعل بلوحة المفاتيح والفأرة لجميع الطرفيات",
  "interactive.offHint": "تمكين التفاعل بلوحة المفاتيح والفأرة لطرفيات الوكلاء الفرعيين (انقر على طرفية لتنشيطها)",
  "interactive.warning": "وضع لوحة المفاتيح والفأرة مفعّل: انقر على طرفية لتنشيط إدخال لوحة المفاتيح والتمرير بعجلة الفأرة أو لوحة اللمس داخلها. انقر خارجها لإلغاء التنشيط واستعادة تمرير الصفحة. تعيد إعادة التحميل الوضع إلى القراءة فقط.",
  "interactive.disconnected": "انقطع الاتصال بالقناة المباشرة؛ لا يُرسل الإدخال ولا يُخزَّن مؤقتًا.",
  "interactive.invalidPayload": "حمولة أمر الطرفية غير صالحة",
  "interactive.sendFailed": "فشل إرسال أمر الطرفية عبر القناة المباشرة",
  "interactive.error": "فشل إدخال الطرفية: {detail}",
  "interactive.unavailable": "إدخال الطرفية غير متاح",
  "interactive.unavailableShort": "الإدخال غير متصل",
  "interactive.tooLarge": "يتجاوز الإدخال حد 64 KiB؛ رُفض الإدخال بالكامل ولم يُرسل أي محتوى.",
  "interactive.queueFull": "قائمة انتظار الأوامر ممتلئة؛ رُفض الإدخال بالكامل.",
  "interactive.indeterminate": "تعذّر تأكيد وصول الإدخال؛ لم تتم إعادة إرساله تلقائيًا.",
  "interactive.dismiss": "تجاهل",
  "interactive.dismissAria": "تجاهل تنبيه الإدخال غير المؤكد",

  "action.confirmCloseSession": "إغلاق {id} وعملية الخاصة به؟",
  "action.closedSession":
    "أُغلقت جلسة {id}. ستدفع القناة المباشرة التحديثات.",
  "action.closeFailed": "فشل الإغلاق: {detail}",
  "action.confirmCloseGroup":
    "إغلاق جميع جلسات الوكلاء الفرعيين البالغ عددها {count} تحت المشرف «{owner}»؟",
  "action.groupEmpty": "لا توجد جلسات نشطة لوكلاء فرعيين في هذه المجموعة.",
  "action.groupPartial":
    "أُغلق {closed}/{matched} من الجلسات؛ الإخفاقات: {failures}",
  "action.groupClosed":
    "أُغلقت جميع جلسات الوكلاء الفرعيين البالغ عددها {count} تحت المشرف «{owner}». ستدفع القناة المباشرة التحديثات.",
  "action.failureJoin": "، ",

  "server.restart": "إعادة تشغيل Runtime",
  "server.restartUpgrade": "إعادة التشغيل والترقية (v{version})",
  "server.restartAria": "إعادة تشغيل Runtime في الخلفية",
  "server.restartConfirm": "يوجد {count} جلسة نشطة قيد التشغيل. ستؤدي إعادة التشغيل إلى إغلاقها. هل تريد المتابعة؟",
  "server.restarting": "جارٍ إعادة تشغيل Runtime، ستتم إعادة الاتصال قريبًا…",
  "server.restartFailed": "فشل إعادة تشغيل Runtime: {detail}",
};
