const dayjs = require("dayjs");
const { db } = require("../db");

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

module.exports = { checkDuplicate };
