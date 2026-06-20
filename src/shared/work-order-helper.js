const dayjs = require("dayjs");
const { db } = require("../db");

function isHighOrCritical(level) {
  return level === "high" || level === "critical";
}

function generateOrderNo(recordId) {
  return `WO${dayjs().format("YYYYMMDDHHmmss")}${String(recordId).padStart(4, "0")}`;
}

function findWorkOrderByRecord(recordId) {
  return db
    .prepare("SELECT * FROM work_orders WHERE record_id = ?")
    .get(recordId);
}

function createWorkOrder(recordId, hazardLevel, now) {
  const orderNo = generateOrderNo(recordId);
  db.prepare(
    `INSERT INTO work_orders (record_id, order_no, hazard_level, status, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', ?, ?)`,
  ).run(recordId, orderNo, hazardLevel, now, now);
  return orderNo;
}

module.exports = {
  isHighOrCritical,
  generateOrderNo,
  findWorkOrderByRecord,
  createWorkOrder,
};
