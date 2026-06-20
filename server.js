const express = require("express");
const cors = require("cors");
const path = require("path");
const dayjs = require("dayjs");
const { initDatabase } = require("./src/db");
const { uploadDir } = require("./src/shared/upload");

const areaTaskRouter = require("./src/routes/area-task");
const recordRouter = require("./src/routes/record");
const workOrderRouter = require("./src/routes/work-order");
const statisticsRouter = require("./src/routes/statistics");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.use("/uploads", express.static(uploadDir));

initDatabase();

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", timestamp: dayjs().format("YYYY-MM-DD HH:mm:ss") });
});

app.use("/api", areaTaskRouter);
app.use("/api", recordRouter);
app.use("/api", workOrderRouter);
app.use("/api", statisticsRouter);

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
