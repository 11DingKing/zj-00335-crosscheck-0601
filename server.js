const express = require("express");
const cors = require("cors");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const dayjs = require("dayjs");
const { v4: uuidv4 } = require("uuid");
const { db, initTables, seedData } = require("./scripts/init-db");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

const uploadDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
app.use("/uploads", express.static(uploadDir));

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `${dayjs().format("YYYYMMDD")}_${uuidv4()}${ext}`);
  },
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });

initTables();
seedData();

const LEVEL_CONFIG = {
  normal: { min: 0, max: 1, label: "正常" },
  low: { min: 2, max: 4, label: "低隐患" },
  medium: { min: 5, max: 7, label: "中隐患" },
  high: { min: 8, max: 10, label: "高隐患" },
  critical: { min: 11, max: 999, label: "严重隐患" },
};

function calcHazardLevel(scores) {
  const total = scores.water + scores.wear + scores.slip + scores.overlength;
  let level = "normal";
  for (const [key, cfg] of Object.entries(LEVEL_CONFIG)) {
    if (total >= cfg.min && total <= cfg.max) {
      level = key;
      break;
    }
  }
  return { total, level };
}

function checkDuplicate(intersectionId, withinDays = 14) {
  const since = dayjs()
    .subtract(withinDays, "day")
    .format("YYYY-MM-DD HH:mm:ss");
  const record = db
    .prepare(
      `SELECT r.* FROM inspection_records r
     WHERE r.intersection_id = ? 
       AND r.created_at >= ?
       AND r.merged_record_id IS NULL
     ORDER BY r.created_at DESC
     LIMIT 1`,
    )
    .get(intersectionId, since);
  return record || null;
}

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

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", timestamp: dayjs().format("YYYY-MM-DD HH:mm:ss") });
});

app.get("/api/areas", (req, res) => {
  const areas = db.prepare("SELECT * FROM areas ORDER BY id").all();
  res.json({ code: 0, data: areas });
});

app.get("/api/inspectors", (req, res) => {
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

app.get("/api/intersections", (req, res) => {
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

app.post("/api/intersections", (req, res) => {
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

app.get("/api/tasks", (req, res) => {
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

app.post("/api/tasks", (req, res) => {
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

app.post("/api/tasks/:id/claim", (req, res) => {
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

app.post("/api/tasks/:id/complete", (req, res) => {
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

app.post("/api/upload", upload.array("photos", 9), (req, res) => {
  const files = req.files || [];
  const urls = files.map((f) => `/uploads/${f.filename}`);
  res.json({ code: 0, data: { urls } });
});

app.get("/api/records", (req, res) => {
  const {
    area_id,
    hazard_level,
    status,
    is_overlength,
    intersection_id,
    task_id,
    page = 1,
    page_size = 20,
  } = req.query;

  let countSql = `SELECT COUNT(*) as cnt FROM inspection_records r
                  LEFT JOIN intersections it ON r.intersection_id = it.id
                  LEFT JOIN areas a ON it.area_id = a.id
                  WHERE r.merged_record_id IS NULL`;
  let dataSql = `SELECT r.*, it.name as intersection_name, it.latitude, it.longitude,
                 a.id as area_id, a.name as area_name,
                 t.task_name, i.name as inspector_name,
                 wo.id as work_order_id, wo.order_no, wo.status as work_order_status
                 FROM inspection_records r
                 LEFT JOIN intersections it ON r.intersection_id = it.id
                 LEFT JOIN areas a ON it.area_id = a.id
                 LEFT JOIN tasks t ON r.task_id = t.id
                 LEFT JOIN inspectors i ON r.inspector_id = i.id
                 LEFT JOIN work_orders wo ON wo.record_id = r.id
                 WHERE r.merged_record_id IS NULL`;

  const params = [];
  const where = [];

  if (area_id) {
    where.push("a.id = ?");
    params.push(area_id);
  }
  if (hazard_level) {
    where.push("r.hazard_level = ?");
    params.push(hazard_level);
  }
  if (status) {
    where.push("r.status = ?");
    params.push(status);
  }
  if (is_overlength !== undefined) {
    where.push("r.is_overlength = ?");
    params.push(is_overlength);
  }
  if (intersection_id) {
    where.push("r.intersection_id = ?");
    params.push(intersection_id);
  }
  if (task_id) {
    where.push("r.task_id = ?");
    params.push(task_id);
  }

  const whereClause = where.length ? " AND " + where.join(" AND ") : "";
  countSql += whereClause;
  dataSql += whereClause;

  const { cnt } = db.prepare(countSql).get(...params);
  const offset = (Number(page) - 1) * Number(page_size);
  dataSql += ` ORDER BY r.created_at DESC LIMIT ? OFFSET ?`;
  params.push(Number(page_size), offset);

  const list = db
    .prepare(dataSql)
    .all(...params)
    .map((r) => ({
      ...r,
      photos: r.photos ? JSON.parse(r.photos) : [],
      level_label: LEVEL_CONFIG[r.hazard_level]?.label || r.hazard_level,
    }));

  res.json({
    code: 0,
    data: {
      list,
      total: cnt,
      page: Number(page),
      page_size: Number(page_size),
    },
  });
});

app.get("/api/records/:id", (req, res) => {
  const r = db
    .prepare(
      `SELECT r.*, it.name as intersection_name, it.latitude, it.longitude,
     a.id as area_id, a.name as area_name,
     t.task_name, i.name as inspector_name,
     wo.id as work_order_id, wo.order_no, wo.status as work_order_status,
     wo.assignee, wo.deadline, wo.rectify_round,
     wo.rectify_content, wo.rectify_remark, wo.rectified_at, wo.closed_at,
     wo.rectify_photos, wo.reviewer, wo.reviewed_at,
     wo.review_water_score, wo.review_wear_score, wo.review_slip_score, wo.review_remark
     FROM inspection_records r
     LEFT JOIN intersections it ON r.intersection_id = it.id
     LEFT JOIN areas a ON it.area_id = a.id
     LEFT JOIN tasks t ON r.task_id = t.id
     LEFT JOIN inspectors i ON r.inspector_id = i.id
     LEFT JOIN work_orders wo ON wo.record_id = r.id
     WHERE r.id = ?`,
    )
    .get(req.params.id);

  if (!r) return res.json({ code: 1, message: "记录不存在" });

  const mergedList = db
    .prepare(
      `SELECT r2.*, i.name as inspector_name FROM inspection_records r2
     LEFT JOIN inspectors i ON r2.inspector_id = i.id
     WHERE r2.merged_record_id = ? ORDER BY r2.created_at`,
    )
    .all(r.id)
    .map((x) => ({ ...x, photos: x.photos ? JSON.parse(x.photos) : [] }));

  const auditLogs = db
    .prepare(
      `SELECT * FROM audit_logs WHERE record_id = ? OR work_order_id IN 
     (SELECT id FROM work_orders WHERE record_id = ?)
     ORDER BY created_at`,
    )
    .all(r.id, r.id);

  let reviewRecords = [];
  if (r.work_order_id) {
    reviewRecords = db
      .prepare(
        `SELECT * FROM review_records WHERE work_order_id = ? ORDER BY rectify_round DESC, reviewed_at DESC`,
      )
      .all(r.work_order_id);
  }

  res.json({
    code: 0,
    data: {
      ...r,
      photos: r.photos ? JSON.parse(r.photos) : [],
      rectify_photos: r.rectify_photos ? JSON.parse(r.rectify_photos) : [],
      level_label: LEVEL_CONFIG[r.hazard_level]?.label || r.hazard_level,
      is_overdue: isOverdue(r.deadline, r.work_order_status),
      overdue_days: getOverdueDays(r.deadline),
      merged_records: mergedList,
      review_records: reviewRecords,
      audit_logs: auditLogs,
    },
  });
});

app.post("/api/records/:id/reopen", (req, res) => {
  const { id } = req.params;
  const { reopen_reason, operator } = req.body;

  const record = db
    .prepare(
      "SELECT * FROM inspection_records WHERE id = ? AND merged_record_id IS NULL",
    )
    .get(id);
  if (!record) return res.json({ code: 1, message: "记录不存在" });
  if (record.status !== "closed" && record.status !== "reported") {
    return res.json({
      code: 1,
      message: "仅已销号或已上报状态的记录可重新打开",
    });
  }

  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  const tx = db.transaction(() => {
    const existOrder = db
      .prepare("SELECT * FROM work_orders WHERE record_id = ?")
      .get(id);

    if (existOrder) {
      db.prepare(
        `UPDATE work_orders SET status = 'pending', closed_at = NULL,
         rectify_content = NULL, rectify_photos = NULL, rectify_remark = NULL, rectified_at = NULL,
         updated_at = ? WHERE id = ?`,
      ).run(now, existOrder.id);
    } else {
      const orderNo = `WO${dayjs().format("YYYYMMDDHHmmss")}${String(id).padStart(4, "0")}`;
      db.prepare(
        `INSERT INTO work_orders (record_id, order_no, hazard_level, status, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, ?)`,
      ).run(id, orderNo, record.hazard_level, now, now);
    }

    db.prepare(
      `UPDATE inspection_records SET status = 'pending_rectify', updated_at = ? WHERE id = ?`,
    ).run(now, id);

    writeAuditLog({
      record_id: id,
      action: "record_reopen",
      operator: operator || null,
      detail: `重新打开记录${reopen_reason ? "：" + reopen_reason : ""}`,
    });
  });

  try {
    tx();
    res.json({ code: 0, data: { id: Number(id) } });
  } catch (e) {
    res.json({ code: 1, message: e.message });
  }
});

app.post("/api/records", (req, res) => {
  const {
    task_id,
    intersection_id,
    inspector_id,
    water_accumulation,
    water_accumulation_score,
    wear_degree,
    wear_degree_score,
    anti_slip,
    anti_slip_score,
    is_overlength,
    overlength_score,
    photos,
    remark,
  } = req.body;

  if (!task_id || !intersection_id || !inspector_id) {
    return res.json({ code: 1, message: "任务、路口、巡查员必填" });
  }

  const { total, level } = calcHazardLevel({
    water: Number(water_accumulation_score || 0),
    wear: Number(wear_degree_score || 0),
    slip: Number(anti_slip_score || 0),
    overlength: Number(overlength_score || 0),
  });

  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  const photoJson = photos ? JSON.stringify(photos) : null;

  const dup = checkDuplicate(Number(intersection_id));
  let recordId;
  let isMerged = false;
  let mergedIntoId = null;

  const tx = db.transaction(() => {
    if (dup) {
      isMerged = true;
      mergedIntoId = dup.id;

      const newTotal = Math.max(dup.total_score, total);
      let newLevel = dup.hazard_level;
      for (const [key, cfg] of Object.entries(LEVEL_CONFIG)) {
        if (newTotal >= cfg.min && newTotal <= cfg.max) {
          newLevel = key;
          break;
        }
      }

      const insertInfo = db
        .prepare(
          `INSERT INTO inspection_records
         (task_id, intersection_id, inspector_id,
          water_accumulation, water_accumulation_score,
          wear_degree, wear_degree_score,
          anti_slip, anti_slip_score,
          is_overlength, overlength_score,
          photos, total_score, hazard_level, status,
          merged_record_id, remark, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reported', ?, ?, ?, ?)`,
        )
        .run(
          task_id,
          intersection_id,
          inspector_id,
          water_accumulation,
          water_accumulation_score,
          wear_degree,
          wear_degree_score,
          anti_slip,
          anti_slip_score,
          is_overlength ? 1 : 0,
          overlength_score,
          photoJson,
          total,
          level,
          dup.id,
          remark || null,
          now,
          now,
        );

      recordId = insertInfo.lastInsertRowid;

      db.prepare(
        `UPDATE inspection_records SET
         water_accumulation = ?, water_accumulation_score = ?,
         wear_degree = ?, wear_degree_score = ?,
         anti_slip = ?, anti_slip_score = ?,
         is_overlength = CASE WHEN ? = 1 THEN 1 ELSE is_overlength END,
         overlength_score = MAX(overlength_score, ?),
         total_score = ?, hazard_level = ?,
         report_count = report_count + 1,
         updated_at = ?
         WHERE id = ?`,
      ).run(
        water_accumulation,
        water_accumulation_score,
        wear_degree,
        wear_degree_score,
        anti_slip,
        anti_slip_score,
        is_overlength ? 1 : 0,
        overlength_score,
        newTotal,
        newLevel,
        now,
        dup.id,
      );

      if (newLevel === "high" || newLevel === "critical") {
        const exist = db
          .prepare("SELECT * FROM work_orders WHERE record_id = ?")
          .get(dup.id);
        if (!exist) {
          const orderNo = `WO${dayjs().format("YYYYMMDDHHmmss")}${String(dup.id).padStart(4, "0")}`;
          db.prepare(
            `INSERT INTO work_orders (record_id, order_no, hazard_level, status, created_at, updated_at)
             VALUES (?, ?, ?, 'pending', ?, ?)`,
          ).run(dup.id, orderNo, newLevel, now, now);
          db.prepare(
            `UPDATE inspection_records SET status = 'pending_rectify', updated_at = ? WHERE id = ?`,
          ).run(now, dup.id);
        } else {
          db.prepare(
            `UPDATE work_orders SET hazard_level = ?, updated_at = ? WHERE id = ?`,
          ).run(newLevel, now, exist.id);
        }
      }

      writeAuditLog({
        record_id: dup.id,
        action: "record_merge",
        operator: `inspector_${inspector_id}`,
        detail: `记录#${recordId}合并至#${dup.id}，累计上报${dup.report_count + 1}次`,
      });
    } else {
      const status =
        level === "high" || level === "critical"
          ? "pending_rectify"
          : "reported";

      const info = db
        .prepare(
          `INSERT INTO inspection_records
         (task_id, intersection_id, inspector_id,
          water_accumulation, water_accumulation_score,
          wear_degree, wear_degree_score,
          anti_slip, anti_slip_score,
          is_overlength, overlength_score,
          photos, total_score, hazard_level, status,
          remark, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          task_id,
          intersection_id,
          inspector_id,
          water_accumulation,
          water_accumulation_score,
          wear_degree,
          wear_degree_score,
          anti_slip,
          anti_slip_score,
          is_overlength ? 1 : 0,
          overlength_score,
          photoJson,
          total,
          level,
          status,
          remark || null,
          now,
          now,
        );
      recordId = info.lastInsertRowid;

      if (level === "high" || level === "critical") {
        const orderNo = `WO${dayjs().format("YYYYMMDDHHmmss")}${String(recordId).padStart(4, "0")}`;
        db.prepare(
          `INSERT INTO work_orders (record_id, order_no, hazard_level, status, created_at, updated_at)
           VALUES (?, ?, ?, 'pending', ?, ?)`,
        ).run(recordId, orderNo, level, now, now);
        writeAuditLog({
          record_id: recordId,
          work_order_id: null,
          action: "work_order_create",
          detail: `自动生成隐患工单：${orderNo}`,
        });
      }

      writeAuditLog({
        record_id: recordId,
        action: "record_create",
        operator: `inspector_${inspector_id}`,
        detail: `新建排查记录，隐患等级：${LEVEL_CONFIG[level]?.label}`,
      });
    }
  });

  try {
    tx();
    res.json({
      code: 0,
      data: {
        id: mergedIntoId || recordId,
        is_merged: isMerged,
        merged_into_id: mergedIntoId,
        hazard_level: level,
        total_score: total,
      },
    });
  } catch (e) {
    res.json({ code: 1, message: e.message });
  }
});

function isOverdue(deadline, status) {
  if (!deadline || status === "closed") return false;
  return dayjs().isAfter(dayjs(deadline));
}

function getOverdueDays(deadline) {
  if (!deadline) return 0;
  const diff = dayjs().diff(dayjs(deadline), "day");
  return diff > 0 ? diff : 0;
}

app.get("/api/work-orders", (req, res) => {
  const {
    hazard_level,
    status,
    area_id,
    is_overdue,
    page = 1,
    page_size = 20,
  } = req.query;

  let countSql = `SELECT COUNT(*) as cnt FROM work_orders wo
                  LEFT JOIN inspection_records r ON wo.record_id = r.id
                  LEFT JOIN intersections it ON r.intersection_id = it.id
                  LEFT JOIN areas a ON it.area_id = a.id
                  WHERE r.merged_record_id IS NULL`;
  let dataSql = `SELECT wo.*, r.hazard_level, r.total_score, r.status as record_status,
                 r.remark as record_remark, r.report_count,
                 it.name as intersection_name, a.name as area_name, a.id as area_id,
                 i.name as inspector_name
                 FROM work_orders wo
                 LEFT JOIN inspection_records r ON wo.record_id = r.id
                 LEFT JOIN intersections it ON r.intersection_id = it.id
                 LEFT JOIN areas a ON it.area_id = a.id
                 LEFT JOIN inspectors i ON r.inspector_id = i.id
                 WHERE r.merged_record_id IS NULL`;

  const params = [];
  const where = [];
  if (hazard_level) {
    where.push("wo.hazard_level = ?");
    params.push(hazard_level);
  }
  if (status) {
    where.push("wo.status = ?");
    params.push(status);
  }
  if (area_id) {
    where.push("a.id = ?");
    params.push(area_id);
  }

  const whereClause = where.length ? " AND " + where.join(" AND ") : "";
  countSql += whereClause;
  dataSql += whereClause;

  let { cnt } = db.prepare(countSql).get(...params) || { cnt: 0 };
  const offset = (Number(page) - 1) * Number(page_size);
  dataSql += ` ORDER BY wo.created_at DESC LIMIT ? OFFSET ?`;
  params.push(Number(page_size), offset);

  let list = db
    .prepare(dataSql)
    .all(...params)
    .map((x) => ({
      ...x,
      rectify_photos: x.rectify_photos ? JSON.parse(x.rectify_photos) : [],
      level_label: LEVEL_CONFIG[x.hazard_level]?.label || x.hazard_level,
      is_overdue: isOverdue(x.deadline, x.status),
      overdue_days: getOverdueDays(x.deadline),
    }));

  if (is_overdue !== undefined) {
    const overdueFlag =
      is_overdue === "true" || is_overdue === 1 || is_overdue === "1";
    list = list.filter((x) => x.is_overdue === overdueFlag);
    cnt = list.length;
  }

  res.json({
    code: 0,
    data: {
      list,
      total: cnt,
      page: Number(page),
      page_size: Number(page_size),
    },
  });
});

app.get("/api/work-orders/overdue", (req, res) => {
  const { area_id, page = 1, page_size = 20 } = req.query;

  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  let countSql = `SELECT COUNT(*) as cnt FROM work_orders wo
                  LEFT JOIN inspection_records r ON wo.record_id = r.id
                  LEFT JOIN intersections it ON r.intersection_id = it.id
                  LEFT JOIN areas a ON it.area_id = a.id
                  WHERE wo.status != 'closed' AND wo.deadline < ?
                    AND r.merged_record_id IS NULL`;
  let dataSql = `SELECT wo.*, r.hazard_level, r.total_score, r.status as record_status,
                 r.remark as record_remark, r.report_count,
                 it.name as intersection_name, a.name as area_name, a.id as area_id,
                 i.name as inspector_name
                 FROM work_orders wo
                 LEFT JOIN inspection_records r ON wo.record_id = r.id
                 LEFT JOIN intersections it ON r.intersection_id = it.id
                 LEFT JOIN areas a ON it.area_id = a.id
                 LEFT JOIN inspectors i ON r.inspector_id = i.id
                 WHERE wo.status != 'closed' AND wo.deadline < ?
                   AND r.merged_record_id IS NULL`;

  const params = [now];
  if (area_id) {
    countSql += " AND a.id = ?";
    dataSql += " AND a.id = ?";
    params.push(area_id);
  }

  const { cnt } = db.prepare(countSql).get(...params);
  const offset = (Number(page) - 1) * Number(page_size);
  dataSql += ` ORDER BY wo.deadline ASC LIMIT ? OFFSET ?`;
  params.push(Number(page_size), offset);

  const list = db
    .prepare(dataSql)
    .all(...params)
    .map((x) => ({
      ...x,
      rectify_photos: x.rectify_photos ? JSON.parse(x.rectify_photos) : [],
      level_label: LEVEL_CONFIG[x.hazard_level]?.label || x.hazard_level,
      is_overdue: true,
      overdue_days: getOverdueDays(x.deadline),
    }));

  res.json({
    code: 0,
    data: {
      list,
      total: cnt,
      page: Number(page),
      page_size: Number(page_size),
    },
  });
});

app.post("/api/work-orders/:id/assign", (req, res) => {
  const { id } = req.params;
  const { assignee, deadline } = req.body;
  if (!assignee) return res.json({ code: 1, message: "整改责任人必填" });
  if (!deadline) return res.json({ code: 1, message: "整改截止时间必填" });

  const order = db.prepare("SELECT * FROM work_orders WHERE id = ?").get(id);
  if (!order) return res.json({ code: 1, message: "工单不存在" });

  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  db.prepare(
    `UPDATE work_orders SET assignee = ?, deadline = ?, status = 'assigned', updated_at = ? WHERE id = ?`,
  ).run(assignee, deadline, now, id);

  writeAuditLog({
    work_order_id: id,
    action: "order_assign",
    detail: `指派给：${assignee}，整改截止：${deadline}`,
  });
  res.json({ code: 0, data: { id: Number(id) } });
});

app.post("/api/work-orders/:id/rectify", (req, res) => {
  const { id } = req.params;
  const { rectify_content, rectify_photos, rectify_remark } = req.body;
  if (!rectify_content) return res.json({ code: 1, message: "整改内容必填" });

  const order = db.prepare("SELECT * FROM work_orders WHERE id = ?").get(id);
  if (!order) return res.json({ code: 1, message: "工单不存在" });
  if (order.status === "closed")
    return res.json({ code: 1, message: "工单已销号" });

  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  db.prepare(
    `UPDATE work_orders SET 
     rectify_content = ?, rectify_photos = ?, rectify_remark = ?,
     rectified_at = ?, status = 'pending_review', updated_at = ?
     WHERE id = ?`,
  ).run(
    rectify_content,
    rectify_photos ? JSON.stringify(rectify_photos) : null,
    rectify_remark || null,
    now,
    now,
    id,
  );

  writeAuditLog({
    work_order_id: id,
    action: "order_rectify",
    detail: `提交整改（第${order.rectify_round}轮）：${rectify_content}`,
  });
  res.json({ code: 0, data: { id: Number(id) } });
});

app.post("/api/work-orders/:id/review", (req, res) => {
  const { id } = req.params;
  const { reviewer, water_score, wear_score, slip_score, review_remark } =
    req.body;

  if (!reviewer) return res.json({ code: 1, message: "复查人必填" });
  if (
    water_score === undefined ||
    wear_score === undefined ||
    slip_score === undefined
  ) {
    return res.json({ code: 1, message: "积水、磨损、防滑三项打分必填" });
  }

  const order = db.prepare("SELECT * FROM work_orders WHERE id = ?").get(id);
  if (!order) return res.json({ code: 1, message: "工单不存在" });
  if (order.status !== "pending_review")
    return res.json({ code: 1, message: "当前状态不可复查，需先提交整改" });

  const total = Number(water_score) + Number(wear_score) + Number(slip_score);
  const isPassed = total <= 1;
  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO review_records 
       (work_order_id, rectify_round, reviewer, water_score, wear_score, slip_score, 
        total_score, is_passed, review_remark, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      order.rectify_round,
      reviewer,
      Number(water_score),
      Number(wear_score),
      Number(slip_score),
      total,
      isPassed ? 1 : 0,
      review_remark || null,
      now,
    );

    if (isPassed) {
      db.prepare(
        `UPDATE work_orders SET 
         reviewer = ?, reviewed_at = ?, 
         review_water_score = ?, review_wear_score = ?, review_slip_score = ?,
         review_remark = ?, status = 'review_passed', updated_at = ?
         WHERE id = ?`,
      ).run(
        reviewer,
        now,
        Number(water_score),
        Number(wear_score),
        Number(slip_score),
        review_remark || null,
        now,
        id,
      );
      writeAuditLog({
        work_order_id: id,
        action: "order_review_pass",
        detail: `复查通过（第${order.rectify_round}轮），打分：积水${water_score}、磨损${wear_score}、防滑${slip_score}，总分${total}${review_remark ? "，备注：" + review_remark : ""}`,
      });
    } else {
      db.prepare(
        `UPDATE work_orders SET 
         reviewer = ?, reviewed_at = ?, 
         review_water_score = ?, review_wear_score = ?, review_slip_score = ?,
         review_remark = ?, rectify_round = rectify_round + 1,
         rectify_content = NULL, rectify_photos = NULL, rectify_remark = NULL, rectified_at = NULL,
         status = 're_review', updated_at = ?
         WHERE id = ?`,
      ).run(
        reviewer,
        now,
        Number(water_score),
        Number(wear_score),
        Number(slip_score),
        review_remark || null,
        now,
        id,
      );
      writeAuditLog({
        work_order_id: id,
        action: "order_review_fail",
        detail: `复查不通过，退回重改（第${order.rectify_round}轮→第${order.rectify_round + 1}轮），打分：积水${water_score}、磨损${wear_score}、防滑${slip_score}，总分${total}${review_remark ? "，备注：" + review_remark : ""}`,
      });
    }
  });

  try {
    tx();
    res.json({
      code: 0,
      data: {
        id: Number(id),
        is_passed: isPassed,
        total_score: total,
        rectify_round: isPassed ? order.rectify_round : order.rectify_round + 1,
      },
    });
  } catch (e) {
    res.json({ code: 1, message: e.message });
  }
});

app.get("/api/work-orders/:id/reviews", (req, res) => {
  const { id } = req.params;
  const reviews = db
    .prepare(
      `SELECT * FROM review_records WHERE work_order_id = ? ORDER BY rectify_round DESC, reviewed_at DESC`,
    )
    .all(id);
  res.json({ code: 0, data: reviews });
});

app.post("/api/work-orders/:id/close", (req, res) => {
  const { id } = req.params;
  const { close_remark } = req.body;

  const order = db.prepare("SELECT * FROM work_orders WHERE id = ?").get(id);
  if (!order) return res.json({ code: 1, message: "工单不存在" });
  if (order.status === "closed")
    return res.json({ code: 1, message: "工单已销号" });
  if (order.status !== "review_passed") {
    return res.json({ code: 1, message: "需复查通过后方可销号" });
  }

  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE work_orders SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ?`,
    ).run(now, now, id);

    db.prepare(
      `UPDATE inspection_records SET status = 'closed', updated_at = ? WHERE id = ?`,
    ).run(now, order.record_id);

    writeAuditLog({
      work_order_id: id,
      record_id: order.record_id,
      action: "order_close",
      detail: `销号完成（共${order.rectify_round}轮整改）${close_remark ? "：" + close_remark : ""}`,
    });
  });

  try {
    tx();
    res.json({
      code: 0,
      data: { id: Number(id), rectify_round: order.rectify_round },
    });
  } catch (e) {
    res.json({ code: 1, message: e.message });
  }
});

app.post("/api/work-orders/:id/reopen", (req, res) => {
  const { id } = req.params;
  const { reopen_reason, deadline } = req.body;

  const order = db.prepare("SELECT * FROM work_orders WHERE id = ?").get(id);
  if (!order) return res.json({ code: 1, message: "工单不存在" });
  if (order.status !== "closed")
    return res.json({ code: 1, message: "仅已销号工单可重新打开" });

  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE work_orders SET status = 'pending', closed_at = NULL,
       rectify_content = NULL, rectify_photos = NULL, rectify_remark = NULL, rectified_at = NULL,
       reviewer = NULL, reviewed_at = NULL, review_water_score = NULL,
       review_wear_score = NULL, review_slip_score = NULL, review_remark = NULL,
       deadline = ?, rectify_round = 1,
       updated_at = ? WHERE id = ?`,
    ).run(deadline || null, now, id);

    db.prepare(
      `UPDATE inspection_records SET status = 'pending_rectify', updated_at = ? WHERE id = ?`,
    ).run(now, order.record_id);

    writeAuditLog({
      work_order_id: id,
      record_id: order.record_id,
      action: "order_reopen",
      detail: `重新打开${reopen_reason ? "：" + reopen_reason : ""}，已清空原有整改记录，整改轮次重置为1${deadline ? "，新截止时间：" + deadline : ""}`,
    });
  });

  try {
    tx();
    res.json({ code: 0, data: { id: Number(id) } });
  } catch (e) {
    res.json({ code: 1, message: e.message });
  }
});

app.get("/api/statistics", (req, res) => {
  const { area_id, start_date, end_date } = req.query;

  const whereClauses = ["r.merged_record_id IS NULL"];
  const params = [];
  if (area_id) {
    whereClauses.push("a.id = ?");
    params.push(area_id);
  }
  if (start_date) {
    whereClauses.push("r.created_at >= ?");
    params.push(start_date);
  }
  if (end_date) {
    whereClauses.push("r.created_at <= ?");
    params.push(end_date + " 23:59:59");
  }
  const where = "WHERE " + whereClauses.join(" AND ");

  const baseJoin = `FROM inspection_records r
                    LEFT JOIN intersections it ON r.intersection_id = it.id
                    LEFT JOIN areas a ON it.area_id = a.id
                    ${where}`;

  const totalCount = db
    .prepare(`SELECT COUNT(*) as cnt ${baseJoin}`)
    .get(...params).cnt;

  const byLevel = db
    .prepare(
      `SELECT r.hazard_level as level, COUNT(*) as count ${baseJoin}
     GROUP BY r.hazard_level`,
    )
    .all(...params);

  const byStatus = db
    .prepare(
      `SELECT r.status, COUNT(*) as count ${baseJoin}
     GROUP BY r.status`,
    )
    .all(...params);

  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  const orderWhereClauses = ["r.merged_record_id IS NULL"];
  const orderParams = [];
  if (area_id) {
    orderWhereClauses.push("a.id = ?");
    orderParams.push(area_id);
  }
  if (start_date) {
    orderWhereClauses.push("wo.created_at >= ?");
    orderParams.push(start_date);
  }
  if (end_date) {
    orderWhereClauses.push("wo.created_at <= ?");
    orderParams.push(end_date + " 23:59:59");
  }
  const orderWhere = "WHERE " + orderWhereClauses.join(" AND ");

  const orderBaseJoin = `FROM work_orders wo
                         LEFT JOIN inspection_records r ON wo.record_id = r.id
                         LEFT JOIN intersections it ON r.intersection_id = it.id
                         LEFT JOIN areas a ON it.area_id = a.id
                         ${orderWhere}`;

  const overdueCount = db
    .prepare(
      `SELECT COUNT(*) as cnt ${orderBaseJoin} AND wo.status != 'closed' AND wo.deadline < ?`,
    )
    .get(...orderParams, now).cnt;

  const avgReviewRoundData = db
    .prepare(
      `SELECT wo.rectify_round, a.id as area_id, a.name as area_name
       ${orderBaseJoin} AND wo.status = 'closed' AND wo.rectify_round IS NOT NULL`,
    )
    .all(...orderParams);

  let totalRounds = 0;
  let roundCount = 0;
  const roundsByArea = {};
  avgReviewRoundData.forEach((item) => {
    totalRounds += item.rectify_round;
    roundCount++;
    if (!roundsByArea[item.area_id]) {
      roundsByArea[item.area_id] = {
        area_id: item.area_id,
        area_name: item.area_name,
        total_rounds: 0,
        count: 0,
      };
    }
    roundsByArea[item.area_id].total_rounds += item.rectify_round;
    roundsByArea[item.area_id].count++;
  });
  const avgReviewRound =
    roundCount > 0 ? Number((totalRounds / roundCount).toFixed(2)) : 0;

  const avgReviewRoundByArea = {};
  for (const [areaId, v] of Object.entries(roundsByArea)) {
    avgReviewRoundByArea[areaId] = {
      area_id: v.area_id,
      area_name: v.area_name,
      avg_review_round:
        v.count > 0 ? Number((v.total_rounds / v.count).toFixed(2)) : 0,
      closed_count: v.count,
    };
  }

  const byArea = db
    .prepare(
      `SELECT a.id as area_id, a.name as area_name,
     COUNT(*) as total_count,
     SUM(CASE WHEN r.status = 'closed' THEN 1 ELSE 0 END) as closed_count,
     SUM(CASE WHEN r.hazard_level = 'critical' THEN 1 ELSE 0 END) as critical_count,
     SUM(CASE WHEN r.hazard_level = 'high' THEN 1 ELSE 0 END) as high_count,
     SUM(CASE WHEN r.is_overlength = 1 THEN 1 ELSE 0 END) as overlength_count
     ${baseJoin}
     GROUP BY a.id, a.name
     ORDER BY a.id`,
    )
    .all(...params)
    .map((ar) => {
      const areaOverdue = db
        .prepare(
          `SELECT COUNT(*) as cnt FROM work_orders wo
           LEFT JOIN inspection_records r ON wo.record_id = r.id
           LEFT JOIN intersections it ON r.intersection_id = it.id
           WHERE it.area_id = ? AND wo.status != 'closed' AND wo.deadline < ?
             AND r.merged_record_id IS NULL`,
        )
        .get(ar.area_id, now).cnt;

      const areaRoundData = avgReviewRoundByArea[ar.area_id] || {
        avg_review_round: 0,
        closed_count: 0,
      };

      return {
        ...ar,
        close_rate:
          ar.total_count > 0
            ? Number(((ar.closed_count / ar.total_count) * 100).toFixed(1))
            : 0,
        overdue_count: areaOverdue,
        avg_review_round: areaRoundData.avg_review_round,
        closed_with_review_count: areaRoundData.closed_count,
      };
    });

  const byOverlength = db
    .prepare(
      `SELECT r.is_overlength, COUNT(*) as count,
     SUM(CASE WHEN r.status = 'closed' THEN 1 ELSE 0 END) as closed_count
     ${baseJoin}
     GROUP BY r.is_overlength`,
    )
    .all(...params)
    .map((x) => ({
      is_overlength: x.is_overlength === 1,
      count: x.count,
      closed_count: x.closed_count,
      close_rate:
        x.count > 0 ? Number(((x.closed_count / x.count) * 100).toFixed(1)) : 0,
    }));

  const cycleData = db
    .prepare(
      `SELECT r.id, r.created_at, wo.closed_at, a.id as area_id, a.name as area_name
     FROM inspection_records r
     LEFT JOIN work_orders wo ON wo.record_id = r.id
     LEFT JOIN intersections it ON r.intersection_id = it.id
     LEFT JOIN areas a ON it.area_id = a.id
     WHERE r.status = 'closed' AND wo.closed_at IS NOT NULL
       AND r.merged_record_id IS NULL
     ${area_id ? " AND a.id = ?" : ""}
     ${start_date ? " AND r.created_at >= ?" : ""}
     ${end_date ? " AND r.created_at <= ?" : ""}
    `,
    )
    .all(...params);

  let avgCycle = 0;
  let cyclesByArea = {};
  if (cycleData.length > 0) {
    let totalCycles = 0;
    let validCount = 0;
    cycleData.forEach((c) => {
      const days = dayjs(c.closed_at).diff(dayjs(c.created_at), "day", true);
      if (days >= 0) {
        totalCycles += days;
        validCount++;
        if (!cyclesByArea[c.area_id])
          cyclesByArea[c.area_id] = {
            area_name: c.area_name,
            sum: 0,
            count: 0,
          };
        cyclesByArea[c.area_id].sum += days;
        cyclesByArea[c.area_id].count++;
      }
    });
    avgCycle =
      validCount > 0 ? Number((totalCycles / validCount).toFixed(1)) : 0;
  }

  const avgCycleByArea = {};
  for (const [areaId, v] of Object.entries(cyclesByArea)) {
    avgCycleByArea[v.area_name] =
      v.count > 0 ? Number((v.sum / v.count).toFixed(1)) : 0;
  }

  const mergedCount = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM inspection_records WHERE merged_record_id IS NOT NULL`,
    )
    .get().cnt;

  const pendingReviewCount = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM work_orders wo
     LEFT JOIN inspection_records r ON wo.record_id = r.id
     WHERE wo.status = 'pending_review' AND r.merged_record_id IS NULL`,
    )
    .get().cnt;

  const reReviewCount = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM work_orders wo
     LEFT JOIN inspection_records r ON wo.record_id = r.id
     WHERE wo.status = 're_review' AND r.merged_record_id IS NULL`,
    )
    .get().cnt;

  res.json({
    code: 0,
    data: {
      total_count: totalCount,
      closed_count: byStatus.find((s) => s.status === "closed")?.count || 0,
      pending_rectify_count:
        byStatus.find((s) => s.status === "pending_rectify")?.count || 0,
      reported_count: byStatus.find((s) => s.status === "reported")?.count || 0,
      pending_review_count: pendingReviewCount,
      re_review_count: reReviewCount,
      overdue_count: overdueCount,
      avg_review_round: avgReviewRound,
      overall_close_rate:
        totalCount > 0
          ? Number(
              (
                ((byStatus.find((s) => s.status === "closed")?.count || 0) /
                  totalCount) *
                100
              ).toFixed(1),
            )
          : 0,
      avg_rectify_cycle_days: avgCycle,
      avg_cycle_by_area: avgCycleByArea,
      avg_review_round_by_area: Object.values(avgReviewRoundByArea),
      merged_count: mergedCount,
      by_level: byLevel.map((l) => ({
        level: l.level,
        count: l.count,
        label: LEVEL_CONFIG[l.level]?.label || l.level,
      })),
      by_status: byStatus,
      by_area: byArea,
      by_overlength: byOverlength,
    },
  });
});

app.get("/api/dashboard", (req, res) => {
  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");
  const areas = db.prepare("SELECT * FROM areas ORDER BY id").all();
  const pendingTasks = db
    .prepare(
      `SELECT t.*, a.name as area_name FROM tasks t
     LEFT JOIN areas a ON t.area_id = a.id
     WHERE t.status IN ('pending', 'in_progress')
     ORDER BY t.start_date`,
    )
    .all();

  const recentRecords = db
    .prepare(
      `SELECT r.*, it.name as intersection_name, a.name as area_name,
     i.name as inspector_name, wo.order_no, wo.status as wo_status
     FROM inspection_records r
     LEFT JOIN intersections it ON r.intersection_id = it.id
     LEFT JOIN areas a ON it.area_id = a.id
     LEFT JOIN inspectors i ON r.inspector_id = i.id
     LEFT JOIN work_orders wo ON wo.record_id = r.id
     WHERE r.merged_record_id IS NULL
     ORDER BY r.created_at DESC LIMIT 10`,
    )
    .all()
    .map((r) => ({
      ...r,
      photos: r.photos ? JSON.parse(r.photos) : [],
      level_label: LEVEL_CONFIG[r.hazard_level]?.label || r.hazard_level,
    }));

  const highLevelOrders = db
    .prepare(
      `SELECT wo.*, it.name as intersection_name, a.name as area_name
     FROM work_orders wo
     LEFT JOIN inspection_records r ON wo.record_id = r.id
     LEFT JOIN intersections it ON r.intersection_id = it.id
     LEFT JOIN areas a ON it.area_id = a.id
     WHERE wo.hazard_level IN ('high', 'critical') AND wo.status != 'closed'
       AND r.merged_record_id IS NULL
     ORDER BY wo.created_at DESC`,
    )
    .all()
    .map((o) => ({
      ...o,
      rectify_photos: o.rectify_photos ? JSON.parse(o.rectify_photos) : [],
      level_label: LEVEL_CONFIG[o.hazard_level]?.label || o.hazard_level,
      is_overdue: isOverdue(o.deadline, o.status),
      overdue_days: getOverdueDays(o.deadline),
    }));

  const overdueOrders = db
    .prepare(
      `SELECT wo.*, it.name as intersection_name, a.name as area_name
     FROM work_orders wo
     LEFT JOIN inspection_records r ON wo.record_id = r.id
     LEFT JOIN intersections it ON r.intersection_id = it.id
     LEFT JOIN areas a ON it.area_id = a.id
     WHERE wo.status != 'closed' AND wo.deadline < ?
       AND r.merged_record_id IS NULL
     ORDER BY wo.deadline ASC`,
    )
    .all(now)
    .map((o) => ({
      ...o,
      rectify_photos: o.rectify_photos ? JSON.parse(o.rectify_photos) : [],
      level_label: LEVEL_CONFIG[o.hazard_level]?.label || o.hazard_level,
      is_overdue: true,
      overdue_days: getOverdueDays(o.deadline),
    }));

  const pendingReviewOrders = db
    .prepare(
      `SELECT wo.*, it.name as intersection_name, a.name as area_name
     FROM work_orders wo
     LEFT JOIN inspection_records r ON wo.record_id = r.id
     LEFT JOIN intersections it ON r.intersection_id = it.id
     LEFT JOIN areas a ON it.area_id = a.id
     WHERE wo.status = 'pending_review'
       AND r.merged_record_id IS NULL
     ORDER BY wo.updated_at DESC`,
    )
    .all()
    .map((o) => ({
      ...o,
      rectify_photos: o.rectify_photos ? JSON.parse(o.rectify_photos) : [],
      level_label: LEVEL_CONFIG[o.hazard_level]?.label || o.hazard_level,
      is_overdue: isOverdue(o.deadline, o.status),
      overdue_days: getOverdueDays(o.deadline),
    }));

  const stats = db
    .prepare(
      `SELECT 
       (SELECT COUNT(*) FROM work_orders wo
         LEFT JOIN inspection_records r ON wo.record_id = r.id
         WHERE wo.status != 'closed' AND wo.deadline < ? AND r.merged_record_id IS NULL) as overdue_count,
       (SELECT COUNT(*) FROM work_orders wo
         LEFT JOIN inspection_records r ON wo.record_id = r.id
         WHERE wo.status = 'pending_review' AND r.merged_record_id IS NULL) as pending_review_count,
       (SELECT COUNT(*) FROM work_orders wo
         LEFT JOIN inspection_records r ON wo.record_id = r.id
         WHERE wo.status = 're_review' AND r.merged_record_id IS NULL) as re_review_count,
       (SELECT COUNT(*) FROM work_orders wo
         LEFT JOIN inspection_records r ON wo.record_id = r.id
         WHERE wo.status = 'closed' AND r.merged_record_id IS NULL) as closed_count,
       (SELECT COUNT(*) FROM work_orders wo
         LEFT JOIN inspection_records r ON wo.record_id = r.id
         WHERE r.merged_record_id IS NULL) as total_count`,
    )
    .get(now);

  res.json({
    code: 0,
    data: {
      areas,
      pending_tasks: pendingTasks,
      recent_records: recentRecords,
      high_level_orders: highLevelOrders,
      overdue_orders: overdueOrders,
      pending_review_orders: pendingReviewOrders,
      stats: {
        overdue_count: stats.overdue_count,
        pending_review_count: stats.pending_review_count,
        re_review_count: stats.re_review_count,
        closed_count: stats.closed_count,
        total_count: stats.total_count,
      },
    },
  });
});

app.use((err, req, res, next) => {
  console.error("[ERROR]", err);
  res.status(500).json({ code: 500, message: err.message || "服务器内部错误" });
});

app.listen(PORT, () => {
  console.log(`\n🚀 路口斑马线隐患排查服务端已启动`);
  console.log(`📡 服务地址: http://localhost:${PORT}`);
  console.log(`📊 API健康检查: http://localhost:${PORT}/api/health`);
  console.log(`📁 上传目录: ${uploadDir}`);
  console.log(`💾 数据库: ${path.join(__dirname, "data", "crosscheck.db")}`);
  console.log("\n📋 主要接口:");
  console.log(
    "  GET  /api/dashboard                    - 仪表盘概览（含超期预警、待复查）",
  );
  console.log("  GET  /api/areas                        - 片区列表");
  console.log("  GET  /api/tasks                        - 排查任务");
  console.log("  POST /api/tasks/:id/claim              - 领取任务");
  console.log("  GET  /api/records                      - 排查记录列表");
  console.log(
    "  GET  /api/records/:id                  - 记录详情（含复查记录）",
  );
  console.log("  POST /api/records                      - 提交排查记录");
  console.log("  POST /api/records/:id/reopen           - 重新打开记录");
  console.log("  POST /api/upload                       - 上传照片");
  console.log(
    "  GET  /api/work-orders                  - 隐患工单（支持is_overdue筛选）",
  );
  console.log("  GET  /api/work-orders/overdue          - 超期预警列表");
  console.log(
    "  POST /api/work-orders/:id/assign       - 指派工单（需传deadline）",
  );
  console.log(
    "  POST /api/work-orders/:id/rectify      - 提交整改（进入待复查）",
  );
  console.log(
    "  POST /api/work-orders/:id/review       - 复查打分（达标销号/不达标重改）",
  );
  console.log("  GET  /api/work-orders/:id/reviews      - 复查历史记录");
  console.log("  POST /api/work-orders/:id/close        - 销号（需复查通过）");
  console.log("  POST /api/work-orders/:id/reopen       - 重新打开工单");
  console.log(
    "  GET  /api/statistics                   - 统计分析（含超期数、平均复查轮次）\n",
  );
});
