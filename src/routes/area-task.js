const express = require("express");
const dayjs = require("dayjs");
const { db } = require("../db");
const { writeAuditLog } = require("../shared/audit-log");
const { upload } = require("../shared/upload");

const router = express.Router();

router.get("/areas", (req, res) => {
  const areas = db.prepare("SELECT * FROM areas ORDER BY id").all();
  res.json({ code: 0, data: areas });
});

router.get("/inspectors", (req, res) => {
  const { area_id } = req.query;
  let sql = `SELECT i.*, a.name as area_name FROM inspectors i
             LEFT JOIN areas a ON i.area_id = a.id WHERE 1=1`;
  const params = [];
  if (area_id) {
    sql += " AND i.area_id = ?";
    params.push(area_id);
  }
  sql += " ORDER BY i.id";
  const rows = db.prepare(sql).all(...params);
  res.json({ code: 0, data: rows });
});

router.get("/intersections", (req, res) => {
  const { area_id } = req.query;
  let sql = `SELECT i.*, a.name as area_name FROM intersections i
             LEFT JOIN areas a ON i.area_id = a.id WHERE 1=1`;
  const params = [];
  if (area_id) {
    sql += " AND i.area_id = ?";
    params.push(area_id);
  }
  sql += " ORDER BY i.id";
  const rows = db.prepare(sql).all(...params);
  res.json({ code: 0, data: rows });
});

router.post("/intersections", (req, res) => {
  const { area_id, name, latitude, longitude } = req.body;
  if (!area_id || !name) {
    return res.json({ code: 1, message: "片区和路口名称必填" });
  }
  try {
    const info = db
      .prepare(
        `INSERT INTO intersections (area_id, name, latitude, longitude, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        area_id,
        name,
        latitude || null,
        longitude || null,
        dayjs().format("YYYY-MM-DD HH:mm:ss"),
      );
    res.json({ code: 0, data: { id: info.lastInsertRowid } });
  } catch (e) {
    if (e.message.includes("UNIQUE")) {
      res.json({ code: 1, message: "该路口已存在" });
    } else {
      res.json({ code: 1, message: e.message });
    }
  }
});

router.get("/tasks", (req, res) => {
  const { area_id, inspector_id, status } = req.query;
  let sql = `SELECT t.*, a.name as area_name, i.name as inspector_name
             FROM tasks t
             LEFT JOIN areas a ON t.area_id = a.id
             LEFT JOIN inspectors i ON t.inspector_id = i.id
             WHERE 1=1`;
  const params = [];
  if (area_id) {
    sql += " AND t.area_id = ?";
    params.push(area_id);
  }
  if (inspector_id) {
    sql += " AND t.inspector_id = ?";
    params.push(inspector_id);
  }
  if (status) {
    sql += " AND t.status = ?";
    params.push(status);
  }
  sql += " ORDER BY t.created_at DESC";
  const rows = db.prepare(sql).all(...params);
  res.json({ code: 0, data: rows });
});

router.post("/tasks", (req, res) => {
  const { area_id, task_name, start_date, end_date, description } = req.body;
  if (!area_id || !task_name || !start_date) {
    return res.json({ code: 1, message: "片区、任务名称、开始日期必填" });
  }
  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  const info = db
    .prepare(
      `INSERT INTO tasks (area_id, task_name, status, start_date, end_date, description, created_at)
       VALUES (?, ?, 'pending', ?, ?, ?, ?)`,
    )
    .run(
      area_id,
      task_name,
      start_date,
      end_date || null,
      description || null,
      now,
    );
  res.json({ code: 0, data: { id: info.lastInsertRowid } });
});

router.post("/tasks/:id/claim", (req, res) => {
  const { id } = req.params;
  const { inspector_id } = req.body;
  if (!inspector_id) {
    return res.json({ code: 1, message: "巡查员ID必填" });
  }
  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
  if (!task) return res.json({ code: 1, message: "任务不存在" });
  if (task.status !== "pending")
    return res.json({ code: 1, message: "任务状态不可领取" });

  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  db.prepare(
    `UPDATE tasks SET inspector_id = ?, status = 'in_progress', assigned_at = ?, updated_at = ? WHERE id = ?`,
  ).run(inspector_id, now, now, id);

  writeAuditLog({
    action: "task_claim",
    operator: `inspector_${inspector_id}`,
    detail: `领取任务#${id}`,
  });
  res.json({ code: 0, data: { id: Number(id) } });
});

router.post("/tasks/:id/complete", (req, res) => {
  const { id } = req.params;
  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
  if (!task) return res.json({ code: 1, message: "任务不存在" });

  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  db.prepare(
    `UPDATE tasks SET status = 'completed', end_date = ?, updated_at = ? WHERE id = ?`,
  ).run(task.end_date || now, now, id);

  writeAuditLog({ action: "task_complete", detail: `完成任务#${id}` });
  res.json({ code: 0, data: { id: Number(id) } });
});

router.post("/upload", upload.array("photos", 9), (req, res) => {
  const files = req.files || [];
  const urls = files.map((f) => `/uploads/${f.filename}`);
  res.json({ code: 0, data: { urls } });
});

module.exports = router;
