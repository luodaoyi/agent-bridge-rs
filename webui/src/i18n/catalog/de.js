/** @type {Record<string, string>} */
export default {
  "doc.title": "Agent Bridge Sitzungen",
  "doc.description":
    "Agent Bridge lokale Sitzungskonsole: Supervisoren (Codex / AGY) und Subagenten (Codex / Pi / OpenCode / AGY / DSH) verwalten",

  "app.skipToSessions": "Zur Sitzungsliste springen",
  "app.brand": "AGENT BRIDGE RUNTIME",
  "app.title": "Supervisor- und Subagenten-Konsole",
  "app.subtitle":
    "Jede Sitzung von Codex oder AGY dient als Supervisor; die von ihr gestarteten Sitzungen von Codex / Pi / OpenCode / AGY / DSH sind ihre Subagenten. Terminalausgaben werden in Echtzeit über WebSocket übertragen. Das Schließen der Seite beendet bestehende Sitzungen nicht.",
  "app.runtimeVersion": "Runtime v{version}",
  "app.githubTitle": "agent-bridge-rs auf GitHub öffnen",
  "app.github": "GitHub",

  "connection.initial": "Live-Kanal wird verbunden",
  "connection.connected": "Live-Kanal verbunden",
  "connection.disconnected": "Live-Kanal getrennt",
  "connection.retrying": "Live-Kanal wird erneut verbunden",
  "connection.reconnect": "Erneut verbinden",
  "connection.reconnectAria": "Live-Kanal manuell erneut verbinden",

  "header.expandAll": "Alle ausklappen",
  "header.collapseAll": "Alle einklappen",

  "lang.label": "Sprache",
  "lang.aria": "Oberflächensprache",

  "theme.aria": "Farbdesign",
  "theme.auto": "Auto",
  "theme.light": "Hell",
  "theme.dark": "Dunkel",
  "theme.title": "{label}-Design",

  "stats.aria": "Sitzungsstatistik",
  "stats.owners": "Supervisoren",
  "stats.sessions": "Subagenten",
  "stats.working": "Aktiv",
  "stats.waiting": "Wartet",
  "stats.done": "Fertig / Leerlauf",

  "stream.initial": "Live-Kanal wird verbunden…",
  "stream.retrying": "Live-Kanal wird erneut verbunden…",
  "stream.disconnected":
    "Live-Kanal getrennt, warte auf erneute Verbindung…",
  "stream.updated": "Live-Update: {time}",
  "stream.waitingData":
    "Live-Kanal verbunden, warte auf Sitzungsdaten…",
  "stream.pushMode": "Push: WebSocket · /api/events",
  "stream.error":
    "Live-Kanal-Fehler: {detail} (wird automatisch erneut versucht)",

  "connecting.title": "Live-Kanal wird verbunden",
  "connecting.body":
    "Eine WebSocket-Verbindung zum lokalen Runtime wird aufgebaut; der erste Sitzungs-Snapshot wird sofort gerendert.",

  "empty.title": "Keine Subagenten-Sitzungen",
  "empty.body":
    "Von Codex oder AGY gestartete Sitzungen von Codex / Pi / OpenCode / AGY / DSH erscheinen hier automatisch als Subagenten und zeigen Terminalausgabe sowie Lebenszyklusstatus.",

  "board.aria": "Supervisor-Gruppen",

  "update.title": "Update verfügbar: v{version}",
  "update.body":
    "Aktuelle Runtime ist v{current}. Bitte die lokale Binärdatei manuell herunterladen und ersetzen, dann neu starten.",
  "update.openRelease": "Neueste Release öffnen",
  "update.dismiss": "Später erinnern",

  "error.renderTitle": "Seiten-Renderfehler",
  "error.reload": "Neu laden",
  "error.unknown": "unbekannter Fehler",
  "error.timeout": "Anfrage zeitüberschritten; automatischer erneuter Versuch",
  "error.brand": "AGENT BRIDGE",

  "activity.working": "Aktiv",
  "activity.waiting": "Wartet",
  "activity.done": "Fertig",
  "activity.stopped": "Beendet",
  "activity.unknown": "Unbekannt",

  "client.unmanaged": "Nicht verfolgt",
  "client.connected": "Supervisor verbunden",
  "client.disconnected": "Supervisor getrennt",
  "client.orphaned": "Wartet auf Auto-Bereinigung",
  "client.closing": "Wird bereinigt",
  "client.unknown": "Unbekannt",

  "lifecycle.unmanaged": "Nicht verwaltet",
  "lifecycle.connected": "Supervisor verbunden",
  "lifecycle.disconnected": "Supervisor getrennt",
  "lifecycle.orphaned": "Bereinigungs-Countdown",
  "lifecycle.closing": "Bereinigung",
  "lifecycle.unknown": "Unbekannt",

  "badge.phase": "PTY-Phase: {phase}",

  "group.supervisor": "Supervisor",
  "group.unowned": "Unbeschriftete Host-Unterhaltung",
  "group.subagentCount": "{n} Subagenten",
  "group.closeAll": "Alle Subagenten dieses Supervisors schließen",
  "group.closeAllAria":
    "Alle Subagenten unter Supervisor {owner} schließen",
  "group.summary.working": "{n} aktiv",
  "group.summary.waiting": "{n} wartend",
  "group.summary.done": "{n} fertig/leerlauf",
  "group.summary.sep": " · ",
  "group.summary.none": "Kein Status",
  "group.idPrefix": "id {id}",

  "session.subagent": "Subagent",
  "session.close": "Sitzung schließen",
  "session.closeAria": "Subagent {id} schließen",
  "session.waitingCollapsed": "Wartet: {reason}",
  "session.waitingNote": "Wartet auf Supervisor: {reason}",
  "session.meta.id": "Sitzungs-ID",
  "session.meta.pid": "Prozess",
  "session.meta.pidValue": "PID {pid}",
  "session.meta.updated": "Zuletzt aktualisiert",
  "session.meta.client": "Supervisor-Verbindung",
  "session.meta.autoClose": "Auto-Bereinigungs-Countdown",
  "session.meta.hook": "Letzter Hook",
  "session.meta.tool": "Aktuelles Werkzeug",
  "session.lifecycle.disconnectedTitle":
    "Supervisor offline — noch kein Schließen",
  "session.lifecycle.disconnectedBody":
    "Running- oder Waiting-Phasen werden nie automatisch geschlossen. Die Karenz beginnt erst nach sicherem Idle oder Endzustand.",
  "session.lifecycle.orphanedTitle": "Auto-Schließen-Countdown",
  "session.lifecycle.orphanedCountdown":
    "Bereinigungsberechtigt in {remaining}",
  "session.lifecycle.orphanedCountdownDue":
    "Frist abgelaufen — warte auf Runtime-Bereinigung",
  "session.lifecycle.orphanedAt":
    "Lokale Bereinigungsfrist {at}; Runtime bereinigt kurz danach",
  "session.lifecycle.orphanedNoDeadline":
    "Verwaist; Runtime meldete keine Bereinigungsfrist.",
  "session.lifecycle.closingTitle": "Sitzung wird geschlossen",
  "session.lifecycle.closingBody":
    "Diese verwaltete Sitzung wird gerade geschlossen.",
  "session.lifecycle.collapsedOrphaned":
    "Bereinigungsberechtigt in {remaining}",
  "session.lifecycle.collapsedOrphanedDue": "Warte auf Runtime-Bereinigung",
  "session.lifecycle.collapsedOrphanedUnknown":
    "Verwaist — Auto-Schließen ausstehend",
  "session.lifecycle.collapsedClosing": "Wird geschlossen",
  "session.meta.cwd": "Arbeitsverzeichnis",
  "session.terminalAria": "Terminal für Subagent {title}",

  "terminal.header": "Terminal · schreibgeschützt live",
  "terminal.headerInteractive": "Terminal · zum Aktivieren klicken",
  "terminal.headerActive": "Terminal · aktiv",
  "terminal.aria": "Terminal für {id}",
  "terminal.resizeAria": "Terminalhöhe anpassen",
  "terminal.resizeTitle": "Ziehen, um die Terminalhöhe anzupassen",
  "terminal.resizeHint": "Pfeiltasten zum Anpassen; Enter stellt die Standardhöhe wieder her",
  "terminal.resizeValue": "{height} Pixel",

  "interactive.label": "Tastatur & Maus",
  "interactive.on": "An",
  "interactive.off": "Aus",
  "interactive.aria": "Tastatur- und Mausinteraktion für alle Terminals ein- oder ausschalten",
  "interactive.offHint": "Tastatur- und Mausinteraktion für Subagent-Terminals einschalten (zum Aktivieren auf ein Terminal klicken)",
  "interactive.warning": "Tastatur- und Mausmodus ist eingeschaltet: Klicke auf ein Terminal, um Tastatureingaben und das Scrollen per Mausrad oder Trackpad darin zu aktivieren. Klicke außerhalb, um es zu deaktivieren und wieder die Seite zu scrollen. Nach dem Neuladen ist der Modus wieder schreibgeschützt.",
  "interactive.disconnected": "Live-Kanal getrennt; Eingaben werden weder gesendet noch zwischengespeichert.",
  "interactive.invalidPayload": "Ungültige Terminalbefehlsdaten",
  "interactive.sendFailed": "Terminalbefehl konnte über den Live-Kanal nicht gesendet werden",
  "interactive.error": "Terminaleingabe fehlgeschlagen: {detail}",
  "interactive.unavailable": "Terminaleingabe nicht verfügbar",
  "interactive.unavailableShort": "Eingabe getrennt",
  "interactive.tooLarge": "Die Eingabe überschreitet das Limit von 64 KiB; sie wurde vollständig abgelehnt und nichts wurde gesendet.",
  "interactive.queueFull": "Die Befehlswarteschlange ist voll; die Eingabe wurde vollständig abgelehnt.",
  "interactive.indeterminate": "Die Zustellung der Eingabe konnte nicht bestätigt werden; sie wurde nicht erneut gesendet.",
  "interactive.dismiss": "Ausblenden",
  "interactive.dismissAria": "Hinweis zu unbestätigten Eingaben ausblenden",

  "action.confirmCloseSession": "{id} und seinen Prozess schließen?",
  "action.closedSession":
    "Sitzung {id} geschlossen. Live-Kanal pusht Updates.",
  "action.closeFailed": "Schließen fehlgeschlagen: {detail}",
  "action.confirmCloseGroup":
    "Alle {count} Subagenten-Sitzungen unter Supervisor „{owner}“ schließen?",
  "action.groupEmpty":
    "Diese Gruppe hat keine aktiven Subagenten-Sitzungen mehr.",
  "action.groupPartial":
    "{closed}/{matched} Sitzungen geschlossen; Fehler: {failures}",
  "action.groupClosed":
    "Alle {count} Subagenten-Sitzungen unter Supervisor „{owner}“ geschlossen. Live-Kanal pusht Updates.",
  "action.failureJoin": ", ",

  "server.restart": "Runtime neu starten",
  "server.restartUpgrade": "Neu starten & aktualisieren (v{version})",
  "server.restartAria": "Hintergrund-Runtime neu starten",
  "server.restartConfirm": "{count} aktive Sitzung(en) laufen noch. Ein Neustart beendet sie. Fortfahren?",
  "server.restarting": "Runtime wird neu gestartet, Verbindung wird wiederhergestellt…",
  "server.restartFailed": "Runtime-Neustart fehlgeschlagen: {detail}",
};
