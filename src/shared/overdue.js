const dayjs = require("dayjs");

function isOverdue(deadline, status) {
  if (!deadline || status === "closed") return false;
  return dayjs().isAfter(dayjs(deadline));
}

function getOverdueDays(deadline) {
  if (!deadline) return 0;
  const diff = dayjs().diff(dayjs(deadline), "day");
  return diff > 0 ? diff : 0;
}

module.exports = { isOverdue, getOverdueDays };
