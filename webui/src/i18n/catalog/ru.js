/** @type {Record<string, string>} */
export default {
  "doc.title": "Сессии Agent Bridge",
  "doc.description":
    "Локальная консоль сессий Agent Bridge: супервизоры Codex / AGY и управление субагентами Codex / Pi / OpenCode / AGY / DSH",

  "app.skipToSessions": "К списку сессий",
  "app.brand": "AGENT BRIDGE RUNTIME",
  "app.title": "Консоль супервизоров и субагентов",
  "app.subtitle":
    "Каждая сессия Codex / AGY выступает супервизором; запущенные ею сессии Codex / Pi / OpenCode / AGY / DSH являются субагентами. Вывод терминала передаётся в реальном времени по WebSocket. Закрытие страницы не завершает существующие сессии.",
  "app.runtimeVersion": "Runtime v{version}",
  "app.githubTitle": "Открыть agent-bridge-rs на GitHub",
  "app.github": "GitHub",

  "connection.initial": "Подключение живого канала",
  "connection.connected": "Живой канал подключён",
  "connection.disconnected": "Живой канал отключён",
  "connection.retrying": "Повторное подключение живого канала",
  "connection.reconnect": "Переподключить",
  "connection.reconnectAria": "Вручную переподключить живой канал",

  "header.expandAll": "Развернуть все",
  "header.collapseAll": "Свернуть все",

  "lang.label": "Язык",
  "lang.aria": "Язык интерфейса",

  "theme.aria": "Цветовая тема",
  "theme.auto": "Авто",
  "theme.light": "Светлая",
  "theme.dark": "Тёмная",
  "theme.title": "Тема: {label}",

  "stats.aria": "Статистика сессий",
  "stats.owners": "Супервизоры",
  "stats.sessions": "Субагенты",
  "stats.working": "Работает",
  "stats.waiting": "Ожидает",
  "stats.done": "Готово / Простой",

  "stream.initial": "Подключение живого канала…",
  "stream.retrying": "Повторное подключение живого канала…",
  "stream.disconnected":
    "Живой канал отключён, ожидание переподключения…",
  "stream.updated": "Обновление: {time}",
  "stream.waitingData":
    "Живой канал подключён, ожидание данных сессий…",
  "stream.pushMode": "Push: WebSocket · /api/events",
  "stream.error":
    "Ошибка живого канала: {detail} (будет повторная попытка)",

  "connecting.title": "Подключение живого канала",
  "connecting.body":
    "Устанавливается WebSocket-соединение с локальным Runtime; первый снимок сессий отобразится сразу.",

  "empty.title": "Нет сессий субагентов",
  "empty.body":
    "Сессии Codex / Pi / OpenCode / AGY / DSH, запущенные Codex / AGY, автоматически появляются здесь как субагенты и показывают вывод терминала и состояние жизненного цикла.",

  "board.aria": "Группы супервизоров",

  "update.title": "Доступно обновление: v{version}",
  "update.body":
    "Текущий Runtime — v{current}. Скачайте и замените локальный бинарный файл вручную, затем перезапустите.",
  "update.openRelease": "Открыть последний Release",
  "update.dismiss": "Напомнить позже",

  "error.renderTitle": "Ошибка отрисовки страницы",
  "error.reload": "Перезагрузить",
  "error.unknown": "неизвестная ошибка",
  "error.timeout": "Время запроса истекло; автоматический повтор",
  "error.brand": "AGENT BRIDGE",

  "activity.working": "Работает",
  "activity.waiting": "Ожидает",
  "activity.done": "Готово",
  "activity.stopped": "Завершён",
  "activity.unknown": "Неизвестно",

  "client.unmanaged": "Не отслеживается",
  "client.connected": "Супервизор в сети",
  "client.disconnected": "Супервизор отключён",
  "client.orphaned": "Ожидание автоочистки",
  "client.closing": "Очистка",
  "client.unknown": "Неизвестно",

  "lifecycle.unmanaged": "Не управляется",
  "lifecycle.connected": "Супервизор в сети",
  "lifecycle.disconnected": "Супервизор офлайн",
  "lifecycle.orphaned": "Обратный отсчёт очистки",
  "lifecycle.closing": "Очистка",
  "lifecycle.unknown": "Неизвестно",

  "badge.phase": "Фаза PTY: {phase}",

  "group.supervisor": "Супервизор",
  "group.unowned": "Диалог хоста без метки",
  "group.subagentCount": "{n} субагентов",
  "group.closeAll": "Закрыть все субагенты этого супервизора",
  "group.closeAllAria":
    "Закрыть все субагенты под супервизором {owner}",
  "group.summary.working": "{n} работает",
  "group.summary.waiting": "{n} ожидает",
  "group.summary.done": "{n} готово/простой",
  "group.summary.sep": " · ",
  "group.summary.none": "Нет статуса",
  "group.idPrefix": "id {id}",

  "session.subagent": "Субагент",
  "session.close": "Закрыть сессию",
  "session.closeAria": "Закрыть субагента {id}",
  "session.waitingCollapsed": "Ожидание: {reason}",
  "session.waitingNote": "Ожидание супервизора: {reason}",
  "session.meta.id": "ID сессии",
  "session.meta.pid": "Процесс",
  "session.meta.pidValue": "PID {pid}",
  "session.meta.updated": "Последнее обновление",
  "session.meta.client": "Подключение супервизора",
  "session.meta.autoClose": "Обратный отсчёт автоочистки",
  "session.meta.hook": "Последний Hook",
  "session.meta.tool": "Текущий инструмент",
  "session.lifecycle.disconnectedTitle":
    "Супервизор офлайн — закрытие ещё не начато",
  "session.lifecycle.disconnectedBody":
    "Фазы Running или Waiting никогда не закрываются автоматически. Льготный период начинается только после безопасного Idle или конечного состояния.",
  "session.lifecycle.orphanedTitle": "Обратный отсчёт автозакрытия",
  "session.lifecycle.orphanedCountdown":
    "Право на очистку через {remaining}",
  "session.lifecycle.orphanedCountdownDue":
    "Срок истёк — ожидание очистки Runtime",
  "session.lifecycle.orphanedAt":
    "Локальный срок права на очистку {at}; Runtime очистит вскоре после",
  "session.lifecycle.orphanedNoDeadline":
    "Сирота; Runtime не сообщил срок права на очистку.",
  "session.lifecycle.closingTitle": "Закрытие сессии",
  "session.lifecycle.closingBody":
    "Эта управляемая сессия сейчас закрывается.",
  "session.lifecycle.collapsedOrphaned": "Право на очистку через {remaining}",
  "session.lifecycle.collapsedOrphanedDue": "Ожидание очистки Runtime",
  "session.lifecycle.collapsedOrphanedUnknown":
    "Сирота — ожидание автозакрытия",
  "session.lifecycle.collapsedClosing": "Закрывается",
  "session.meta.cwd": "Рабочий каталог",
  "session.terminalAria": "Терминал субагента {title}",

  "terminal.header": "Терминал · только чтение, live",
  "terminal.headerInteractive": "Терминал · нажмите для активации",
  "terminal.headerActive": "Терминал · активен",
  "terminal.aria": "Терминал для {id}",
  "terminal.resizeAria": "Изменить высоту терминала",
  "terminal.resizeTitle": "Перетащите, чтобы изменить высоту терминала",
  "terminal.resizeHint": "Стрелки — изменить высоту; Enter — сбросить к высоте по умолчанию",
  "terminal.resizeValue": "{height} пикс.",

  "interactive.label": "Клавиатура и мышь",
  "interactive.on": "Вкл",
  "interactive.off": "Выкл",
  "interactive.aria": "Включить или выключить управление клавиатурой и мышью для всех терминалов",
  "interactive.offHint": "Разрешить управление клавиатурой и мышью в терминалах субагентов (нажмите на терминал для активации)",
  "interactive.warning": "Управление клавиатурой и мышью разрешено: нажмите на терминал, чтобы активировать ввод с клавиатуры и прокрутку колёсиком мыши или трекпадом внутри него. Нажмите вне терминала, чтобы деактивировать его и снова прокручивать страницу. После перезагрузки включается режим только для чтения.",
  "interactive.disconnected": "Живой канал отключён; ввод не отправляется и не буферизуется.",
  "interactive.invalidPayload": "Недопустимые данные команды терминала",
  "interactive.sendFailed": "Не удалось отправить команду терминала по живому каналу",
  "interactive.error": "Ошибка ввода в терминал: {detail}",
  "interactive.unavailable": "Ввод в терминал недоступен",
  "interactive.unavailableShort": "ввод офлайн",
  "interactive.tooLarge": "Объём ввода превышает лимит 64 KiB; ввод отклонён целиком, ничего не отправлено.",
  "interactive.queueFull": "Очередь команд заполнена; ввод отклонён целиком.",
  "interactive.indeterminate": "Не удалось подтвердить доставку ввода; повторная отправка не выполнялась.",
  "interactive.dismiss": "Скрыть",
  "interactive.dismissAria": "Скрыть уведомление о неподтверждённом вводе",

  "action.confirmCloseSession": "Закрыть {id} и его процесс?",
  "action.closedSession":
    "Сессия {id} закрыта. Живой канал отправит обновления.",
  "action.closeFailed": "Не удалось закрыть: {detail}",
  "action.confirmCloseGroup":
    "Закрыть все {count} сессий субагентов под супервизором «{owner}»?",
  "action.groupEmpty":
    "В этой группе нет активных сессий субагентов.",
  "action.groupPartial":
    "Закрыто {closed}/{matched} сессий; ошибки: {failures}",
  "action.groupClosed":
    "Закрыты все {count} сессий субагентов под супервизором «{owner}». Живой канал отправит обновления.",
  "action.failureJoin": ", ",

  "server.restart": "Перезапустить Runtime",
  "server.restartUpgrade": "Перезапустить и обновить (v{version})",
  "server.restartAria": "Перезапустить фоновый Runtime",
  "server.restartConfirm": "Активных сессий: {count}. Перезапуск закроет их. Продолжить?",
  "server.restarting": "Перезапуск Runtime, скоро переподключимся…",
  "server.restartFailed": "Не удалось перезапустить Runtime: {detail}",
};
