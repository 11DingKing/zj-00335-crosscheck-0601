const express = require("express");
const dayjs = require("dayjs");
const { db } = require("../db");
const { LEVEL_CONFIG, getLevelLabel } = require("../shared/hazard-level");
const { isOverdue, getOverdueDays } = require("../shared/overdue");

const router = express.Router();

router.get("/statistics", (req, res) => {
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

router.get("/dashboard", (req, res) => {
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

module.exports = router;
