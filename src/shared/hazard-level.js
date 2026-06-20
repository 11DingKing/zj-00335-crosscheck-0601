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

function levelFromTotal(total) {
  for (const [key, cfg] of Object.entries(LEVEL_CONFIG)) {
    if (total >= cfg.min && total <= cfg.max) {
      return key;
    }
  }
  return "normal";
}

function getLevelLabel(level) {
  return LEVEL_CONFIG[level]?.label || level;
}

module.exports = {
  LEVEL_CONFIG,
  calcHazardLevel,
  levelFromTotal,
  getLevelLabel,
};
