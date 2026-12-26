/** @type {Record<string, string>} */
export default {
  "doc.title": "Sessions Agent Bridge",
  "doc.description":
    "Console locale Agent Bridge : superviseurs Codex / AGY et gestion des sous-agents Codex / Pi / OpenCode / AGY / DSH",

  "app.skipToSessions": "Aller à la liste des sessions",
  "app.brand": "AGENT BRIDGE RUNTIME",
  "app.title": "Console superviseurs et sous-agents",
  "app.subtitle":
    "Chaque session Codex / AGY fait office de superviseur ; les sessions Codex / Pi / OpenCode / AGY / DSH qu'elle lance sont ses sous-agents. La sortie du terminal est diffusée en temps réel via WebSocket. Fermer la page ne met pas fin aux sessions existantes.",
  "app.runtimeVersion": "Runtime v{version}",
  "app.githubTitle": "Ouvrir agent-bridge-rs sur GitHub",
  "app.github": "GitHub",

  "connection.initial": "Connexion du canal en direct",
  "connection.connected": "Canal en direct connecté",
  "connection.disconnected": "Canal en direct déconnecté",
  "connection.retrying": "Reconnexion du canal en direct",
  "connection.reconnect": "Reconnecter",
  "connection.reconnectAria": "Reconnecter manuellement le canal en direct",

  "header.expandAll": "Tout développer",
  "header.collapseAll": "Tout réduire",

  "lang.label": "Langue",
  "lang.aria": "Langue de l’interface",

  "theme.aria": "Thème de couleur",
  "theme.auto": "Auto",
  "theme.light": "Clair",
  "theme.dark": "Sombre",
  "theme.title": "Thème {label}",

  "stats.aria": "Statistiques des sessions",
  "stats.owners": "Superviseurs",
  "stats.sessions": "Sous-agents",
  "stats.working": "En cours",
  "stats.waiting": "En attente",
  "stats.done": "Terminé / Inactif",

  "stream.initial": "Connexion du canal en direct…",
  "stream.retrying": "Reconnexion du canal en direct…",
  "stream.disconnected":
    "Canal en direct déconnecté, attente de reconnexion…",
  "stream.updated": "Mise à jour en direct : {time}",
  "stream.waitingData":
    "Canal en direct connecté, en attente des données de session…",
  "stream.pushMode": "Push : WebSocket · /api/events",
  "stream.error":
    "Erreur du canal en direct : {detail} (nouvel essai automatique)",

  "connecting.title": "Connexion du canal en direct",
  "connecting.body":
    "Une connexion WebSocket vers le Runtime local est en cours ; le premier instantané de session s’affichera immédiatement.",

  "empty.title": "Aucune session de sous-agent",
  "empty.body":
    "Les sessions Codex / Pi / OpenCode / AGY / DSH lancées par Codex / AGY apparaissent automatiquement ici comme sous-agents et affichent la sortie du terminal ainsi que l’état du cycle de vie.",

  "board.aria": "Groupes de superviseurs",

  "update.title": "Mise à jour disponible : v{version}",
  "update.body":
    "Le Runtime actuel est v{current}. Téléchargez et remplacez manuellement le binaire local, puis redémarrez pour appliquer.",
  "update.openRelease": "Ouvrir la dernière Release",
  "update.dismiss": "Me le rappeler plus tard",

  "error.renderTitle": "Erreur de rendu de page",
  "error.reload": "Recharger",
  "error.unknown": "erreur inconnue",
  "error.timeout": "Délai de requête dépassé ; nouvel essai automatique",
  "error.brand": "AGENT BRIDGE",

  "activity.working": "En cours",
  "activity.waiting": "En attente",
  "activity.done": "Terminé",
  "activity.stopped": "Arrêté",
  "activity.unknown": "Inconnu",

  "client.unmanaged": "Non suivi",
  "client.connected": "Superviseur en ligne",
  "client.disconnected": "Superviseur déconnecté",
  "client.orphaned": "Nettoyage auto en attente",
  "client.closing": "Nettoyage en cours",
  "client.unknown": "Inconnu",

  "lifecycle.unmanaged": "Non géré",
  "lifecycle.connected": "Superviseur en ligne",
  "lifecycle.disconnected": "Superviseur hors ligne",
  "lifecycle.orphaned": "Compte à rebours nettoyage",
  "lifecycle.closing": "Nettoyage",
  "lifecycle.unknown": "Inconnu",

  "badge.phase": "Phase PTY : {phase}",

  "group.supervisor": "Superviseur",
  "group.unowned": "Conversation hôte sans libellé",
  "group.subagentCount": "{n} sous-agents",
  "group.closeAll": "Fermer tous les sous-agents de ce superviseur",
  "group.closeAllAria":
    "Fermer tous les sous-agents sous le superviseur {owner}",
  "group.summary.working": "{n} en cours",
  "group.summary.waiting": "{n} en attente",
  "group.summary.done": "{n} terminé/inactif",
  "group.summary.sep": " · ",
  "group.summary.none": "Aucun statut",
  "group.idPrefix": "id {id}",

  "session.subagent": "Sous-agent",
  "session.close": "Fermer la session",
  "session.closeAria": "Fermer le sous-agent {id}",
  "session.waitingCollapsed": "En attente : {reason}",
  "session.waitingNote": "En attente du superviseur : {reason}",
  "session.meta.id": "ID de session",
  "session.meta.pid": "Processus",
  "session.meta.pidValue": "PID {pid}",
  "session.meta.updated": "Dernière mise à jour",
  "session.meta.client": "Connexion du superviseur",
  "session.meta.autoClose": "Compte à rebours auto-nettoyage",
  "session.meta.hook": "Dernier Hook",
  "session.meta.tool": "Outil actuel",
  "session.lifecycle.disconnectedTitle":
    "Superviseur hors ligne — pas encore de fermeture",
  "session.lifecycle.disconnectedBody":
    "Les phases Running ou Waiting ne sont jamais fermées automatiquement. Le délai de grâce ne commence qu’après une phase Idle ou terminale sûre.",
  "session.lifecycle.orphanedTitle": "Compte à rebours de fermeture auto",
  "session.lifecycle.orphanedCountdown":
    "Éligible au nettoyage dans {remaining}",
  "session.lifecycle.orphanedCountdownDue":
    "Échéance dépassée — en attente du nettoyage Runtime",
  "session.lifecycle.orphanedAt":
    "Échéance locale d’éligibilité au nettoyage {at} ; le Runtime nettoie peu après",
  "session.lifecycle.orphanedNoDeadline":
    "Orpheline ; le Runtime n’a pas signalé d’échéance d’éligibilité au nettoyage.",
  "session.lifecycle.closingTitle": "Fermeture de la session",
  "session.lifecycle.closingBody":
    "Cette session gérée est en cours de fermeture.",
  "session.lifecycle.collapsedOrphaned":
    "Éligible au nettoyage dans {remaining}",
  "session.lifecycle.collapsedOrphanedDue": "En attente du nettoyage Runtime",
  "session.lifecycle.collapsedOrphanedUnknown":
    "Orpheline — fermeture auto en attente",
  "session.lifecycle.collapsedClosing": "Fermeture en cours",
  "session.meta.cwd": "Répertoire de travail",
  "session.terminalAria": "Terminal du sous-agent {title}",

  "terminal.header": "Terminal · lecture seule en direct",
  "terminal.headerInteractive": "Terminal · cliquer pour activer",
  "terminal.headerActive": "Terminal · actif",
  "terminal.aria": "Terminal pour {id}",
  "terminal.resizeAria": "Redimensionner la hauteur du terminal",
  "terminal.resizeTitle": "Glisser pour redimensionner la hauteur du terminal",
  "terminal.resizeHint": "Utilisez les flèches pour redimensionner ; Entrée rétablit la hauteur par défaut",
  "terminal.resizeValue": "{height} pixels",

  "interactive.label": "Clavier et souris",
  "interactive.on": "Activé",
  "interactive.off": "Désactivé",
  "interactive.aria": "Activer ou désactiver les interactions au clavier et à la souris pour tous les terminaux",
  "interactive.offHint": "Autoriser le clavier et la souris dans les terminaux des sous-agents (cliquez sur un terminal pour l’activer)",
  "interactive.warning": "Le mode clavier et souris est activé : cliquez sur un terminal pour y activer la saisie au clavier et le défilement avec la molette ou le pavé tactile. Cliquez à l’extérieur pour le désactiver et rétablir le défilement de la page. Le rechargement rétablit le mode lecture seule.",
  "interactive.disconnected": "Canal en direct déconnecté ; la saisie n'est ni envoyée ni mise en mémoire tampon.",
  "interactive.invalidPayload": "Charge utile de commande terminal invalide",
  "interactive.sendFailed": "Échec de l'envoi de la commande terminal via le canal en direct",
  "interactive.error": "Échec de la saisie terminal : {detail}",
  "interactive.unavailable": "Saisie terminal indisponible",
  "interactive.unavailableShort": "saisie hors ligne",
  "interactive.tooLarge": "La saisie dépasse la limite de 64 KiB ; elle a été entièrement refusée et rien n'a été envoyé.",
  "interactive.queueFull": "La file de commandes est pleine ; la saisie a été entièrement refusée.",
  "interactive.indeterminate": "La transmission de la saisie n'a pas pu être confirmée ; elle n'a pas été renvoyée.",
  "interactive.dismiss": "Ignorer",
  "interactive.dismissAria": "Ignorer l'avis de saisie non confirmée",

  "action.confirmCloseSession": "Fermer {id} et son processus ?",
  "action.closedSession":
    "Session {id} fermée. Le canal en direct poussera les mises à jour.",
  "action.closeFailed": "Échec de la fermeture : {detail}",
  "action.confirmCloseGroup":
    "Fermer les {count} sessions de sous-agents sous le superviseur « {owner} » ?",
  "action.groupEmpty":
    "Ce groupe n’a plus de sessions de sous-agents actives.",
  "action.groupPartial":
    "Fermé {closed}/{matched} sessions ; échecs : {failures}",
  "action.groupClosed":
    "Les {count} sessions de sous-agents sous le superviseur « {owner} » ont été fermées. Le canal en direct poussera les mises à jour.",
  "action.failureJoin": ", ",

  "server.restart": "Redémarrer Runtime",
  "server.restartUpgrade": "Redémarrer et mettre à jour (v{version})",
  "server.restartAria": "Redémarrer le Runtime en arrière-plan",
  "server.restartConfirm": "{count} session(s) active(s) en cours. Le redémarrage les fermera. Continuer ?",
  "server.restarting": "Redémarrage du Runtime, reconnexion imminente…",
  "server.restartFailed": "Échec du redémarrage du Runtime : {detail}",
};
