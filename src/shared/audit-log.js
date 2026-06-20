const dayjs = require("dayjs");
const { db } = require("../db");

function writeAuditLog(data) {
  db.prepare(
    `INSERT INTO audit_logs (record_id, work_order_id, action, operator, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    data.record_id || null,
    data.work_order_id || null,
    data.action,
    data.operator || null,
    data.detail || null,
    dayjs().format("YYYY-MM-DD HH:mm:ss"),
  );
}

module.exports = { writeAuditLog };
