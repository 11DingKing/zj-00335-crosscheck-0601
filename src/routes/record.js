const express = require("express");
const dayjs = require("dayjs");
const { db } = require("../db");
const {
  LEVEL_CONFIG,
  calcHazardLevel,
  levelFromTotal,
  getLevelLabel,
} = require("../shared/hazard-level");
const { checkDuplicate } = require("../shared/duplicate");
const {
  isHighOrCritical,
  createWorkOrder,
  findWorkOrderByRecord,
} = require("../shared/work-order-helper");
const { writeAuditLog } = require("../shared/audit-log");
const { isOverdue, getOverdueDays } = require("../shared/overdue");

const router = express.Router();

router.get("/records", (req, res) => {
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

router.get("/records/:id", (req, res) => {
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

router.post("/records/:id/reopen", (req, res) => {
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
    const existOrder = findWorkOrderByRecord(id);

    if (existOrder) {
      db.prepare(
        `UPDATE work_orders SET status = 'pending', closed_at = NULL,
         rectify_content = NULL, rectify_photos = NULL, rectify_remark = NULL, rectified_at = NULL,
         updated_at = ? WHERE id = ?`,
      ).run(now, existOrder.id);
    } else {
      createWorkOrder(id, record.hazard_level, now);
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

router.post("/records", (req, res) => {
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
      const newLevel = levelFromTotal(newTotal);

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

      if (isHighOrCritical(newLevel)) {
        const exist = findWorkOrderByRecord(dup.id);
        if (!exist) {
          createWorkOrder(dup.id, newLevel, now);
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
      const status = isHighOrCritical(level) ? "pending_rectify" : "reported";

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

      if (isHighOrCritical(level)) {
        const orderNo = createWorkOrder(recordId, level, now);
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

module.exports = router;
