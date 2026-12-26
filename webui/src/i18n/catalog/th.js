/** @type {Record<string, string>} */
export default {
  "doc.title": "เซสชัน Agent Bridge",
  "doc.description":
    "คอนโซลเซสชันท้องถิ่นของ Agent Bridge: จัดการ Codex / AGY ซูเปอร์ไวเซอร์และ Codex / Pi / OpenCode / AGY / DSH ซับเอเจนต์",

  "app.skipToSessions": "ข้ามไปยังรายการเซสชัน",
  "app.brand": "AGENT BRIDGE RUNTIME",
  "app.title": "คอนโซลซูเปอร์ไวเซอร์และซับเอเจนต์",
  "app.subtitle":
    "แต่ละเซสชัน Codex / AGY ทำหน้าที่เป็นซูเปอร์ไวเซอร์ เซสชัน Codex / Pi / OpenCode / AGY / DSH ที่เปิดใช้จะเป็นซับเอเจนต์ เอาต์พุตเทอร์มินัลถูกส่งแบบเรียลไทม์ผ่าน WebSocket การปิดหน้าเว็บจะไม่ยุติเซสชันที่มีอยู่",
  "app.runtimeVersion": "Runtime v{version}",
  "app.githubTitle": "เปิด agent-bridge-rs บน GitHub",
  "app.github": "GitHub",

  "connection.initial": "กำลังเชื่อมต่อช่องถ่ายทอดสด",
  "connection.connected": "เชื่อมต่อช่องถ่ายทอดสดแล้ว",
  "connection.disconnected": "ช่องถ่ายทอดสดขาดการเชื่อมต่อ",
  "connection.retrying": "กำลังเชื่อมต่อช่องถ่ายทอดสดใหม่",
  "connection.reconnect": "เชื่อมต่อใหม่",
  "connection.reconnectAria": "เชื่อมต่อช่องถ่ายทอดสดด้วยตนเอง",

  "header.expandAll": "ขยายทั้งหมด",
  "header.collapseAll": "ยุบทั้งหมด",

  "lang.label": "ภาษา",
  "lang.aria": "ภาษาของอินเทอร์เฟซ",

  "theme.aria": "ชุดสี",
  "theme.auto": "อัตโนมัติ",
  "theme.light": "สว่าง",
  "theme.dark": "มืด",
  "theme.title": "ชุดสี{label}",

  "stats.aria": "สถิติเซสชัน",
  "stats.owners": "ซูเปอร์ไวเซอร์",
  "stats.sessions": "ซับเอเจนต์",
  "stats.working": "กำลังทำงาน",
  "stats.waiting": "รออินพุต",
  "stats.done": "เสร็จ / ว่าง",

  "stream.initial": "กำลังเชื่อมต่อช่องถ่ายทอดสด…",
  "stream.retrying": "กำลังเชื่อมต่อช่องถ่ายทอดสดใหม่…",
  "stream.disconnected": "ช่องถ่ายทอดสดขาดการเชื่อมต่อ รอเชื่อมต่อใหม่…",
  "stream.updated": "อัปเดตสด: {time}",
  "stream.waitingData": "เชื่อมต่อช่องถ่ายทอดสดแล้ว รอข้อมูลเซสชัน…",
  "stream.pushMode": "พุช: WebSocket · /api/events",
  "stream.error": "ข้อผิดพลาดช่องถ่ายทอดสด: {detail} (จะลองใหม่อัตโนมัติ)",

  "connecting.title": "กำลังเชื่อมต่อช่องถ่ายทอดสด",
  "connecting.body":
    "กำลังสร้างการเชื่อมต่อ WebSocket ไปยัง Runtime ท้องถิ่น สแนปช็อตเซสชันแรกจะแสดงทันที",

  "empty.title": "ไม่มีเซสชันซับเอเจนต์",
  "empty.body":
    "เซสชัน Codex / Pi / OpenCode / AGY / DSH ที่ Codex / AGY เริ่มต้นจะปรากฏที่นี่โดยอัตโนมัติในฐานะซับเอเจนต์ พร้อมแสดงเอาต์พุตเทอร์มินัลและสถานะวงจรชีวิต",

  "board.aria": "กลุ่มซูเปอร์ไวเซอร์",

  "update.title": "มีอัปเดต: v{version}",
  "update.body":
    "Runtime ปัจจุบันคือ v{current} ดาวน์โหลดและแทนที่ไบนารีท้องถิ่นด้วยตนเอง แล้วรีสตาร์ทเพื่อใช้งาน",
  "update.openRelease": "เปิด Release ล่าสุด",
  "update.dismiss": "เตือนฉันทีหลัง",

  "error.renderTitle": "ข้อผิดพลาดในการเรนเดอร์หน้า",
  "error.reload": "โหลดใหม่",
  "error.unknown": "ข้อผิดพลาดที่ไม่ทราบสาเหตุ",
  "error.timeout": "คำขอหมดเวลา จะลองใหม่อัตโนมัติ",
  "error.brand": "AGENT BRIDGE",

  "activity.working": "กำลังทำงาน",
  "activity.waiting": "รออินพุต",
  "activity.done": "เสร็จ",
  "activity.stopped": "ออกแล้ว",
  "activity.unknown": "ไม่ทราบ",

  "client.unmanaged": "ไม่ได้ติดตาม",
  "client.connected": "ซูเปอร์ไวเซอร์ออนไลน์",
  "client.disconnected": "ซูเปอร์ไวเซอร์ตัดการเชื่อมต่อ",
  "client.orphaned": "รอการล้างอัตโนมัติ",
  "client.closing": "กำลังล้าง",
  "client.unknown": "ไม่ทราบ",

  "lifecycle.unmanaged": "ไม่มีการจัดการ",
  "lifecycle.connected": "ซูเปอร์ไวเซอร์ออนไลน์",
  "lifecycle.disconnected": "ซูเปอร์ไวเซอร์ออฟไลน์",
  "lifecycle.orphaned": "นับถอยหลังการล้าง",
  "lifecycle.closing": "กำลังล้าง",
  "lifecycle.unknown": "ไม่ทราบ",

  "badge.phase": "เฟส PTY: {phase}",

  "group.supervisor": "ซูเปอร์ไวเซอร์",
  "group.unowned": "บทสนทนาโฮสต์ที่ไม่มีป้ายกำกับ",
  "group.subagentCount": "ซับเอเจนต์ {n} รายการ",
  "group.closeAll": "ปิดซับเอเจนต์ทั้งหมดของซูเปอร์ไวเซอร์นี้",
  "group.closeAllAria":
    "ปิด ซับเอเจนต์ทั้งหมดภายใต้ซูเปอร์ไวเซอร์ {owner}",
  "group.summary.working": "กำลังทำงาน {n}",
  "group.summary.waiting": "รออินพุต {n}",
  "group.summary.done": "เสร็จ/ว่าง {n}",
  "group.summary.sep": " · ",
  "group.summary.none": "ไม่มีสถานะ",
  "group.idPrefix": "id {id}",

  "session.subagent": "ซับเอเจนต์",
  "session.close": "ปิดเซสชัน",
  "session.closeAria": "ปิดซับเอเจนต์ {id}",
  "session.waitingCollapsed": "รอ: {reason}",
  "session.waitingNote": "รอซูเปอร์ไวเซอร์: {reason}",
  "session.meta.id": "รหัสเซสชัน",
  "session.meta.pid": "โปรเซส",
  "session.meta.pidValue": "PID {pid}",
  "session.meta.updated": "อัปเดตล่าสุด",
  "session.meta.client": "การเชื่อมต่อซูเปอร์ไวเซอร์",
  "session.meta.autoClose": "นับถอยหลังการล้างอัตโนมัติ",
  "session.meta.hook": "Hook ล่าสุด",
  "session.meta.tool": "เครื่องมือปัจจุบัน",
  "session.meta.cwd": "ไดเรกทอรีทำงาน",
  "session.terminalAria": "เทอร์มินัลของซับเอเจนต์ {title}",

  "session.lifecycle.disconnectedTitle": "ซูเปอร์ไวเซอร์ออฟไลน์ — ยังไม่ปิด",
  "session.lifecycle.disconnectedBody":
    "ขั้น Running หรือ Waiting จะไม่ถูกปิดอัตโนมัติ ระยะผ่อนผันเริ่มหลังถึงสถานะ Idle หรือสถานะปลายทางที่ปลอดภัยเท่านั้น",
  "session.lifecycle.orphanedTitle": "นับถอยหลังปิดอัตโนมัติ",
  "session.lifecycle.orphanedCountdown": "มีสิทธิ์ล้างใน {remaining}",
  "session.lifecycle.orphanedCountdownDue":
    "เลยกำหนดสิทธิ์ล้างแล้ว — รอ Runtime ล้าง",
  "session.lifecycle.orphanedAt":
    "กำหนดสิทธิ์ล้างท้องถิ่น {at} Runtime จะล้างไม่นานหลังจากนั้น",
  "session.lifecycle.orphanedNoDeadline":
    "สถานะกำพร้า Runtime ไม่ได้รายงานกำหนดสิทธิ์ล้าง",
  "session.lifecycle.closingTitle": "กำลังปิดเซสชัน",
  "session.lifecycle.closingBody":
    "เซสชันที่มีการจัดการนี้กำลังถูกปิดอยู่",
  "session.lifecycle.collapsedOrphaned": "มีสิทธิ์ล้างใน {remaining}",
  "session.lifecycle.collapsedOrphanedDue": "รอ Runtime ล้าง",
  "session.lifecycle.collapsedOrphanedUnknown": "กำพร้า — รอปิดอัตโนมัติ",
  "session.lifecycle.collapsedClosing": "กำลังปิด",

  "terminal.header": "เทอร์มินัล · ถ่ายทอดสดอ่านอย่างเดียว",
  "terminal.headerInteractive": "เทอร์มินัล · คลิกเพื่อเปิดใช้งาน",
  "terminal.headerActive": "เทอร์มินัล · เปิดใช้งานแล้ว",
  "terminal.aria": "เทอร์มินัลของ {id}",
  "terminal.resizeAria": "ปรับความสูงเทอร์มินัล",
  "terminal.resizeTitle": "ลากเพื่อปรับความสูงเทอร์มินัล",
  "terminal.resizeHint": "ใช้ปุ่มลูกศรปรับขนาด กด Enter เพื่อรีเซ็ตเป็นความสูงเริ่มต้น",
  "terminal.resizeValue": "{height} พิกเซล",

  "interactive.label": "แป้นพิมพ์และเมาส์",
  "interactive.on": "เปิด",
  "interactive.off": "ปิด",
  "interactive.aria": "เปิดหรือปิดการโต้ตอบด้วยแป้นพิมพ์และเมาส์สำหรับเทอร์มินัลทั้งหมด",
  "interactive.offHint": "อนุญาตให้ใช้แป้นพิมพ์และเมาส์ในเทอร์มินัลของเอเจนต์ย่อย (คลิกเทอร์มินัลเพื่อเปิดใช้งาน)",
  "interactive.warning": "เปิดโหมดแป้นพิมพ์และเมาส์แล้ว: คลิกเทอร์มินัลเพื่อเปิดใช้งานการป้อนข้อมูลด้วยแป้นพิมพ์และการเลื่อนด้วยล้อเมาส์หรือแทร็กแพดภายในเทอร์มินัลนั้น คลิกด้านนอกเพื่อปิดใช้งานและกลับไปเลื่อนหน้าเว็บ การโหลดหน้าใหม่จะกลับสู่โหมดอ่านอย่างเดียว",
  "interactive.disconnected": "ช่องถ่ายทอดสดขาดการเชื่อมต่อ อินพุตจะไม่ถูกส่งและไม่ถูกบัฟเฟอร์",
  "interactive.invalidPayload": "เพย์โหลดคำสั่งเทอร์มินัลไม่ถูกต้อง",
  "interactive.sendFailed": "ส่งคำสั่งเทอร์มินัลผ่านช่องถ่ายทอดสดไม่สำเร็จ",
  "interactive.error": "การป้อนเทอร์มินัลล้มเหลว: {detail}",
  "interactive.unavailable": "การป้อนเทอร์มินัลใช้ไม่ได้",
  "interactive.unavailableShort": "อินพุตออฟไลน์",
  "interactive.tooLarge": "อินพุตเกินขีดจำกัด 64 KiB ระบบปฏิเสธอินพุตทั้งหมดและไม่ได้ส่งข้อมูลใด ๆ",
  "interactive.queueFull": "คิวคำสั่งเต็ม ระบบปฏิเสธอินพุตทั้งหมด",
  "interactive.indeterminate": "ไม่สามารถยืนยันได้ว่าอินพุตถูกส่งถึงแล้ว จึงไม่มีการส่งซ้ำอัตโนมัติ",
  "interactive.dismiss": "ปิด",
  "interactive.dismissAria": "ปิดการแจ้งเตือนอินพุตที่ไม่ได้รับการยืนยัน",

  "action.confirmCloseSession": "ปิด {id} และโปรเซส ของมันหรือไม่?",
  "action.closedSession":
    "ปิดเซสชัน {id} แล้ว ช่องถ่ายทอดสดจะพุชการอัปเดต",
  "action.closeFailed": "ปิดไม่สำเร็จ: {detail}",
  "action.confirmCloseGroup":
    "ปิดเซสชันซับเอเจนต์ทั้ง {count} รายการภายใต้ซูเปอร์ไวเซอร์ “{owner}” หรือไม่?",
  "action.groupEmpty": "กลุ่มนี้ไม่มีเซสชันซับเอเจนต์ที่ใช้งานอยู่",
  "action.groupPartial":
    "ปิดแล้ว {closed}/{matched} เซสชัน ความล้มเหลว: {failures}",
  "action.groupClosed":
    "ปิดเซสชันซับเอเจนต์ทั้ง {count} รายการภายใต้ซูเปอร์ไวเซอร์ “{owner}” แล้ว ช่องถ่ายทอดสดจะพุชการอัปเดต",
  "action.failureJoin": ", ",

  "server.restart": "รีสตาร์ต Runtime",
  "server.restartUpgrade": "รีสตาร์ตและอัปเกรด (v{version})",
  "server.restartAria": "รีสตาร์ต Runtime เบื้องหลัง",
  "server.restartConfirm": "มีเซสชันที่ทำงานอยู่ {count} รายการ การรีสตาร์ตจะปิดเซสชันเหล่านี้ ดำเนินการต่อหรือไม่?",
  "server.restarting": "กำลังรีสตาร์ต Runtime และจะเชื่อมต่อใหม่ในสักครู่…",
  "server.restartFailed": "รีสตาร์ต Runtime ไม่สำเร็จ: {detail}",
};
