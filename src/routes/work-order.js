const express = require("express");
const dayjs = require("dayjs");
const { db } = require("../db");
const { LEVEL_CONFIG, getLevelLabel } = require("../shared/hazard-level");
const { writeAuditLog } = require("../shared/audit-log");
const { isOverdue, getOverdueDays } = require("../shared/overdue");

const router = express.Router();

router.get("/work-orders", (req, res) => {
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

router.get("/work-orders/overdue", (req, res) => {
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

router.post("/work-orders/:id/assign", (req, res) => {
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

router.post("/work-orders/:id/rectify", (req, res) => {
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

router.post("/work-orders/:id/review", (req, res) => {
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

router.get("/work-orders/:id/reviews", (req, res) => {
  const { id } = req.params;
  const reviews = db
    .prepare(
      `SELECT * FROM review_records WHERE work_order_id = ? ORDER BY rectify_round DESC, reviewed_at DESC`,
    )
    .all(id);
  res.json({ code: 0, data: reviews });
});

router.post("/work-orders/:id/close", (req, res) => {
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

router.post("/work-orders/:id/reopen", (req, res) => {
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

module.exports = router;
