/** @type {Record<string, string>} */
export default {
  "doc.title": "Sesiones Agent Bridge",
  "doc.description":
    "Consola local de sesiones Agent Bridge: supervisores Codex / AGY y gestión de subagentes Codex / Pi / OpenCode / AGY / DSH",

  "app.skipToSessions": "Saltar a la lista de sesiones",
  "app.brand": "AGENT BRIDGE RUNTIME",
  "app.title": "Consola de supervisores y subagentes",
  "app.subtitle":
    "Cada sesión de Codex / AGY actúa como supervisor; las sesiones de Codex / Pi / OpenCode / AGY / DSH que lanza son sus subagentes. La salida del terminal se transmite en tiempo real vía WebSocket. Cerrar la página no detiene las sesiones existentes.",
  "app.runtimeVersion": "Runtime v{version}",
  "app.githubTitle": "Abrir agent-bridge-rs en GitHub",
  "app.github": "GitHub",

  "connection.initial": "Conectando el canal en vivo",
  "connection.connected": "Canal en vivo conectado",
  "connection.disconnected": "Canal en vivo desconectado",
  "connection.retrying": "Reconectando el canal en vivo",
  "connection.reconnect": "Reconectar",
  "connection.reconnectAria": "Reconectar manualmente el canal en vivo",

  "header.expandAll": "Expandir todo",
  "header.collapseAll": "Contraer todo",

  "lang.label": "Idioma",
  "lang.aria": "Idioma de la interfaz",

  "theme.aria": "Tema de color",
  "theme.auto": "Auto",
  "theme.light": "Claro",
  "theme.dark": "Oscuro",
  "theme.title": "Tema {label}",

  "stats.aria": "Estadísticas de sesiones",
  "stats.owners": "Supervisores",
  "stats.sessions": "Subagentes",
  "stats.working": "En curso",
  "stats.waiting": "En espera",
  "stats.done": "Listo / Inactivo",

  "stream.initial": "Conectando el canal en vivo…",
  "stream.retrying": "Reconectando el canal en vivo…",
  "stream.disconnected": "Canal en vivo desconectado, esperando reconexión…",
  "stream.updated": "Actualización en vivo: {time}",
  "stream.waitingData": "Canal en vivo conectado, esperando datos de sesión…",
  "stream.pushMode": "Push: WebSocket · /api/events",
  "stream.error": "Error del canal en vivo: {detail} (se reintentará automáticamente)",

  "connecting.title": "Conectando el canal en vivo",
  "connecting.body":
    "Se está estableciendo una conexión WebSocket con el Runtime local; la primera instantánea de sesión se mostrará de inmediato.",

  "empty.title": "No hay sesiones de subagentes",
  "empty.body":
    "Las sesiones de Codex / Pi / OpenCode / AGY / DSH iniciadas por Codex / AGY aparecen aquí automáticamente como subagentes y muestran la salida del terminal y el estado del ciclo de vida.",

  "board.aria": "Grupos de supervisores",

  "update.title": "Actualización disponible: v{version}",
  "update.body":
    "El Runtime actual es v{current}. Descargue y reemplace manualmente el binario local, luego reinicie para aplicar los cambios.",
  "update.openRelease": "Abrir el último Release",
  "update.dismiss": "Recordármelo más tarde",

  "error.renderTitle": "Error de renderizado de la página",
  "error.reload": "Recargar",
  "error.unknown": "error desconocido",
  "error.timeout": "La solicitud agotó el tiempo de espera; reintentando automáticamente",
  "error.brand": "AGENT BRIDGE",

  "activity.working": "En curso",
  "activity.waiting": "En espera",
  "activity.done": "Listo",
  "activity.stopped": "Finalizado",
  "activity.unknown": "Desconocido",

  "client.unmanaged": "Sin seguimiento",
  "client.connected": "Supervisor en línea",
  "client.disconnected": "Supervisor desconectado",
  "client.orphaned": "Limpieza automática pendiente",
  "client.closing": "Limpiando",
  "client.unknown": "Desconocido",

  "lifecycle.unmanaged": "No gestionado",
  "lifecycle.connected": "Supervisor en línea",
  "lifecycle.disconnected": "Supervisor desconectado",
  "lifecycle.orphaned": "Cuenta atrás de limpieza",
  "lifecycle.closing": "Limpiando",
  "lifecycle.unknown": "Desconocido",

  "badge.phase": "Fase PTY: {phase}",

  "group.supervisor": "Supervisor",
  "group.unowned": "Conversación del anfitrión sin etiqueta",
  "group.subagentCount": "{n} subagentes",
  "group.closeAll": "Cerrar todos los subagentes de este supervisor",
  "group.closeAllAria":
    "Cerrar todos los subagentes bajo el supervisor {owner}",
  "group.summary.working": "{n} en curso",
  "group.summary.waiting": "{n} en espera",
  "group.summary.done": "{n} listo/inactivo",
  "group.summary.sep": " · ",
  "group.summary.none": "Sin estado",
  "group.idPrefix": "id {id}",

  "session.subagent": "Subagente",
  "session.close": "Cerrar sesión",
  "session.closeAria": "Cerrar el subagente {id}",
  "session.waitingCollapsed": "En espera: {reason}",
  "session.waitingNote": "Esperando al supervisor: {reason}",
  "session.meta.id": "ID de sesión",
  "session.meta.pid": "Proceso",
  "session.meta.pidValue": "PID {pid}",
  "session.meta.updated": "Última actualización",
  "session.meta.client": "Conexión del supervisor",
  "session.meta.autoClose": "Cuenta atrás de limpieza automática",
  "session.meta.hook": "Último Hook",
  "session.meta.tool": "Herramienta actual",
  "session.meta.cwd": "Directorio de trabajo",
  "session.terminalAria": "Terminal del subagente {title}",

  "session.lifecycle.disconnectedTitle": "Supervisor desconectado — aún no se cierra",
  "session.lifecycle.disconnectedBody":
    "Las fases Running o Waiting nunca se cierran automáticamente. El período de gracia comienza solo tras una fase Idle o terminal segura.",
  "session.lifecycle.orphanedTitle": "Cuenta atrás de cierre automático",
  "session.lifecycle.orphanedCountdown": "Elegible para limpieza en {remaining}",
  "session.lifecycle.orphanedCountdownDue":
    "Plazo de elegibilidad superado — esperando la limpieza del Runtime",
  "session.lifecycle.orphanedAt":
    "Plazo local de elegibilidad para limpieza {at}; el Runtime limpia poco después",
  "session.lifecycle.orphanedNoDeadline":
    "Huérfana; el Runtime no informó un plazo de elegibilidad para limpieza.",
  "session.lifecycle.closingTitle": "Cerrando la sesión",
  "session.lifecycle.closingBody":
    "Esta sesión gestionada se está cerrando ahora.",
  "session.lifecycle.collapsedOrphaned": "Elegible para limpieza en {remaining}",
  "session.lifecycle.collapsedOrphanedDue": "Esperando la limpieza del Runtime",
  "session.lifecycle.collapsedOrphanedUnknown": "Huérfana — cierre automático pendiente",
  "session.lifecycle.collapsedClosing": "Cerrando ahora",

  "terminal.header": "Terminal · solo lectura en vivo",
  "terminal.headerInteractive": "Terminal · haz clic para activar",
  "terminal.headerActive": "Terminal · activo",
  "terminal.aria": "Terminal de {id}",
  "terminal.resizeAria": "Redimensionar la altura del terminal",
  "terminal.resizeTitle": "Arrastre para redimensionar la altura del terminal",
  "terminal.resizeHint": "Use las teclas de flecha para redimensionar; Intro restablece la altura predeterminada",
  "terminal.resizeValue": "{height} píxeles",

  "interactive.label": "Teclado y ratón",
  "interactive.on": "Activado",
  "interactive.off": "Desactivado",
  "interactive.aria": "Activar o desactivar la interacción con teclado y ratón en todos los terminales",
  "interactive.offHint": "Habilitar teclado y ratón en los terminales de subagentes (haz clic en un terminal para activarlo)",
  "interactive.warning": "El modo de teclado y ratón está habilitado: haz clic en un terminal para activar la entrada de teclado y el desplazamiento con la rueda o el panel táctil dentro de él. Haz clic fuera para desactivarlo y volver a desplazar la página. Al recargar se restablece el modo de solo lectura.",
  "interactive.disconnected": "Canal en vivo desconectado; la entrada no se envía ni se almacena en búfer.",
  "interactive.invalidPayload": "Carga útil de comando de terminal no válida",
  "interactive.sendFailed": "No se pudo enviar el comando de terminal por el canal en vivo",
  "interactive.error": "Error de entrada del terminal: {detail}",
  "interactive.unavailable": "Entrada del terminal no disponible",
  "interactive.unavailableShort": "entrada desconectada",
  "interactive.tooLarge": "La entrada supera el límite de 64 KiB; se rechazó por completo y no se envió nada.",
  "interactive.queueFull": "La cola de comandos está llena; la entrada se rechazó por completo.",
  "interactive.indeterminate": "No se pudo confirmar la entrega de la entrada; no se volvió a enviar.",
  "interactive.dismiss": "Descartar",
  "interactive.dismissAria": "Descartar aviso de entrada no confirmada",

  "action.confirmCloseSession": "¿Cerrar {id} y su proceso?",
  "action.closedSession":
    "Sesión {id} cerrada. El canal en vivo enviará las actualizaciones.",
  "action.closeFailed": "Error al cerrar: {detail}",
  "action.confirmCloseGroup":
    "¿Cerrar las {count} sesiones de subagentes bajo el supervisor «{owner}»?",
  "action.groupEmpty": "Este grupo no tiene sesiones de subagentes activas.",
  "action.groupPartial":
    "Cerradas {closed}/{matched} sesiones; fallos: {failures}",
  "action.groupClosed":
    "Cerradas las {count} sesiones de subagentes bajo el supervisor «{owner}». El canal en vivo enviará las actualizaciones.",
  "action.failureJoin": ", ",

  "server.restart": "Reiniciar Runtime",
  "server.restartUpgrade": "Reiniciar y actualizar (v{version})",
  "server.restartAria": "Reiniciar Runtime en segundo plano",
  "server.restartConfirm": "Hay {count} sesión(es) activa(s). Reiniciar el Runtime las cerrará. ¿Continuar?",
  "server.restarting": "Reiniciando Runtime, reconectando en breve…",
  "server.restartFailed": "Error al reiniciar Runtime: {detail}",
};
