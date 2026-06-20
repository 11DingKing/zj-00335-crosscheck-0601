const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");
const dayjs = require("dayjs");

const dataDir = path.join(__dirname, "..", "data");
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, "crosscheck.db");
const db = new Database(dbPath);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

function initTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS areas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inspectors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT,
      area_id INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (area_id) REFERENCES areas(id)
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      area_id INTEGER NOT NULL,
      inspector_id INTEGER,
      task_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      start_date TEXT NOT NULL,
      end_date TEXT,
      description TEXT,
      created_at TEXT NOT NULL,
      assigned_at TEXT,
      updated_at TEXT,
      FOREIGN KEY (area_id) REFERENCES areas(id),
      FOREIGN KEY (inspector_id) REFERENCES inspectors(id)
    );

    CREATE TABLE IF NOT EXISTS intersections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      area_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      latitude REAL,
      longitude REAL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (area_id) REFERENCES areas(id),
      UNIQUE(area_id, name)
    );

    CREATE TABLE IF NOT EXISTS inspection_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      intersection_id INTEGER NOT NULL,
      inspector_id INTEGER NOT NULL,
      water_accumulation TEXT NOT NULL,
      water_accumulation_score INTEGER NOT NULL,
      wear_degree TEXT NOT NULL,
      wear_degree_score INTEGER NOT NULL,
      anti_slip TEXT NOT NULL,
      anti_slip_score INTEGER NOT NULL,
      is_overlength INTEGER NOT NULL DEFAULT 0,
      overlength_score INTEGER NOT NULL DEFAULT 0,
      photos TEXT,
      total_score INTEGER NOT NULL,
      hazard_level TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'reported',
      report_count INTEGER NOT NULL DEFAULT 1,
      merged_record_id INTEGER,
      remark TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES tasks(id),
      FOREIGN KEY (intersection_id) REFERENCES intersections(id),
      FOREIGN KEY (inspector_id) REFERENCES inspectors(id),
      FOREIGN KEY (merged_record_id) REFERENCES inspection_records(id)
    );

    CREATE TABLE IF NOT EXISTS work_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id INTEGER NOT NULL UNIQUE,
      order_no TEXT NOT NULL UNIQUE,
      hazard_level TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      assignee TEXT,
      deadline TEXT,
      rectify_round INTEGER NOT NULL DEFAULT 1,
      rectify_content TEXT,
      rectify_photos TEXT,
      rectify_remark TEXT,
      rectified_at TEXT,
      reviewer TEXT,
      reviewed_at TEXT,
      review_water_score INTEGER,
      review_wear_score INTEGER,
      review_slip_score INTEGER,
      review_remark TEXT,
      closed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (record_id) REFERENCES inspection_records(id)
    );

    CREATE TABLE IF NOT EXISTS review_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      work_order_id INTEGER NOT NULL,
      rectify_round INTEGER NOT NULL,
      reviewer TEXT,
      water_score INTEGER NOT NULL,
      wear_score INTEGER NOT NULL,
      slip_score INTEGER NOT NULL,
      total_score INTEGER NOT NULL,
      is_passed INTEGER NOT NULL DEFAULT 0,
      review_remark TEXT,
      reviewed_at TEXT NOT NULL,
      FOREIGN KEY (work_order_id) REFERENCES work_orders(id)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id INTEGER,
      work_order_id INTEGER,
      action TEXT NOT NULL,
      operator TEXT,
      detail TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (record_id) REFERENCES inspection_records(id),
      FOREIGN KEY (work_order_id) REFERENCES work_orders(id)
    );

    CREATE INDEX IF NOT EXISTS idx_records_intersection ON inspection_records(intersection_id);
    CREATE INDEX IF NOT EXISTS idx_records_status ON inspection_records(status);
    CREATE INDEX IF NOT EXISTS idx_records_level ON inspection_records(hazard_level);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON work_orders(status);
    CREATE INDEX IF NOT EXISTS idx_orders_deadline ON work_orders(deadline);
    CREATE INDEX IF NOT EXISTS idx_orders_round ON work_orders(rectify_round);
    CREATE INDEX IF NOT EXISTS idx_reviews_order ON review_records(work_order_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_round ON review_records(rectify_round);

    -- 迁移现有数据，添加默认整改时限（7天）
    UPDATE work_orders SET deadline = datetime(created_at, '+7 days') WHERE deadline IS NULL;
    UPDATE work_orders SET rectify_round = 1 WHERE rectify_round IS NULL;
  `);
}

function seedData() {
  const now = dayjs().format("YYYY-MM-DD HH:mm:ss");

  const areaCount = db.prepare("SELECT COUNT(*) as cnt FROM areas").get().cnt;
  if (areaCount > 0) return;

  const insertArea = db.prepare(
    "INSERT INTO areas (name, description, created_at) VALUES (?, ?, ?)",
  );
  const areaIds = [];
  const areas = [
    ["城东区", "涵盖城东区所有主次干道交叉口"],
    ["城西区", "涵盖城西区商业密集区及周边道路"],
    ["城南区", "涵盖城南区新建道路及居住区周边"],
    ["城北区", "涵盖城北区工业区及交通枢纽周边"],
  ];
  areas.forEach(([name, desc]) => {
    const info = insertArea.run(name, desc, now);
    areaIds.push(info.lastInsertRowid);
  });

  const insertInspector = db.prepare(
    "INSERT INTO inspectors (name, phone, area_id, created_at) VALUES (?, ?, ?, ?)",
  );
  const inspectorIds = [];
  const inspectors = [
    ["张伟", "13800000001", areaIds[0]],
    ["李娜", "13800000002", areaIds[0]],
    ["王强", "13800000003", areaIds[1]],
    ["赵敏", "13800000004", areaIds[1]],
    ["陈刚", "13800000005", areaIds[2]],
    ["刘洋", "13800000006", areaIds[2]],
    ["孙丽", "13800000007", areaIds[3]],
    ["周明", "13800000008", areaIds[3]],
  ];
  inspectors.forEach(([name, phone, areaId]) => {
    const info = insertInspector.run(name, phone, areaId, now);
    inspectorIds.push(info.lastInsertRowid);
  });

  const insertTask = db.prepare(
    `INSERT INTO tasks (area_id, inspector_id, task_name, status, start_date, description, created_at, assigned_at) 
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const taskIds = [];
  const tasks = [
    [
      areaIds[0],
      inspectorIds[0],
      "城东区6月份第2轮排查",
      "in_progress",
      dayjs().format("YYYY-MM-DD"),
      "重点排查雨天易积水路段",
      now,
      now,
    ],
    [
      areaIds[0],
      inspectorIds[1],
      "城东区文教区专项排查",
      "pending",
      dayjs().add(1, "day").format("YYYY-MM-DD"),
      "学校周边斑马线",
      now,
      null,
    ],
    [
      areaIds[1],
      inspectorIds[2],
      "城西区商业区排查",
      "in_progress",
      dayjs().format("YYYY-MM-DD"),
      "人流量大的商业中心周边",
      now,
      now,
    ],
    [
      areaIds[1],
      inspectorIds[3],
      "城西区老旧路段排查",
      "pending",
      dayjs().add(2, "day").format("YYYY-MM-DD"),
      "建成10年以上路段",
      now,
      null,
    ],
    [
      areaIds[2],
      inspectorIds[4],
      "城南区新建道路排查",
      "in_progress",
      dayjs().format("YYYY-MM-DD"),
      "新建小区周边道路",
      now,
      now,
    ],
    [
      areaIds[3],
      inspectorIds[6],
      "城北区交通枢纽排查",
      "pending",
      dayjs().add(1, "day").format("YYYY-MM-DD"),
      "火车站、客运站周边",
      now,
      null,
    ],
  ];
  tasks.forEach((t) => {
    const info = insertTask.run(...t);
    taskIds.push(info.lastInsertRowid);
  });

  const insertIntersection = db.prepare(
    "INSERT INTO intersections (area_id, name, latitude, longitude, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const intersectionIds = [];
  const intersections = [
    [areaIds[0], "解放路与人民路交叉口", 30.2741, 120.1551],
    [areaIds[0], "中山路与建设路交叉口", 30.2785, 120.1623],
    [areaIds[0], "文一路与学院路交叉口", 30.2812, 120.1489],
    [areaIds[1], "延安路与庆春路交叉口", 30.2658, 120.1587],
    [areaIds[1], "武林广场周边交叉口", 30.2701, 120.1654],
    [areaIds[1], "文三路与古墩路交叉口", 30.2823, 120.1325],
    [areaIds[2], "江南大道与江虹路交叉口", 30.2145, 120.2156],
    [areaIds[2], "月明路与江汉路交叉口", 30.2189, 120.2087],
    [areaIds[3], "莫干山路与石祥路交叉口", 30.3156, 120.1245],
    [areaIds[3], "上塘路与德胜路交叉口", 30.3012, 120.1456],
  ];
  intersections.forEach(([areaId, name, lat, lng]) => {
    const info = insertIntersection.run(areaId, name, lat, lng, now);
    intersectionIds.push(info.lastInsertRowid);
  });

  const insertRecord = db.prepare(
    `INSERT INTO inspection_records 
     (task_id, intersection_id, inspector_id, 
      water_accumulation, water_accumulation_score,
      wear_degree, wear_degree_score,
      anti_slip, anti_slip_score,
      is_overlength, overlength_score,
      photos, total_score, hazard_level, status, merged_record_id, remark, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const insertWorkOrder = db.prepare(
    `INSERT INTO work_orders 
     (record_id, order_no, hazard_level, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );

  const records = [
    {
      taskIdx: 0,
      intersectionIdx: 0,
      inspectorIdx: 0,
      water: "无积水",
      waterScore: 0,
      wear: "轻微磨损",
      wearScore: 1,
      slip: "防滑良好",
      slipScore: 0,
      overlength: 0,
      overScore: 0,
      photos: '["photo1_1.jpg","photo1_2.jpg"]',
      total: 1,
      level: "normal",
      status: "reported",
      remark: "整体状况良好",
    },
    {
      taskIdx: 0,
      intersectionIdx: 1,
      inspectorIdx: 0,
      water: "少量积水(1cm)",
      waterScore: 2,
      wear: "严重磨损露底",
      wearScore: 4,
      slip: "防滑较差",
      slipScore: 3,
      overlength: 0,
      overScore: 0,
      photos: '["photo2_1.jpg","photo2_2.jpg","photo2_3.jpg"]',
      total: 9,
      level: "high",
      status: "pending_rectify",
      remark: "斑马线磨损严重，雨天积水易打滑",
    },
    {
      taskIdx: 2,
      intersectionIdx: 3,
      inspectorIdx: 2,
      water: "严重积水(5cm以上)",
      waterScore: 5,
      wear: "中度磨损",
      wearScore: 2,
      slip: "防滑一般",
      slipScore: 2,
      overlength: 1,
      overScore: 3,
      photos: '["photo3_1.jpg","photo3_2.jpg"]',
      total: 12,
      level: "critical",
      status: "pending_rectify",
      remark: "排水系统堵塞，积水严重，斑马线超长且湿滑",
    },
    {
      taskIdx: 2,
      intersectionIdx: 4,
      inspectorIdx: 2,
      water: "少量积水(1cm)",
      waterScore: 2,
      wear: "轻微磨损",
      wearScore: 1,
      slip: "防滑良好",
      slipScore: 0,
      overlength: 0,
      overScore: 0,
      photos: '["photo4_1.jpg"]',
      total: 3,
      level: "low",
      status: "reported",
      remark: "轻微积水，无需整改",
    },
    {
      taskIdx: 2,
      intersectionIdx: 5,
      inspectorIdx: 3,
      water: "积水(3cm)",
      waterScore: 3,
      wear: "严重磨损露底",
      wearScore: 4,
      slip: "防滑较差",
      slipScore: 3,
      overlength: 0,
      overScore: 0,
      photos: '["photo5_1.jpg","photo5_2.jpg"]',
      total: 10,
      level: "high",
      status: "closed",
      remark: "已完成整改",
    },
    {
      taskIdx: 4,
      intersectionIdx: 6,
      inspectorIdx: 4,
      water: "无积水",
      waterScore: 0,
      wear: "轻微磨损",
      wearScore: 1,
      slip: "防滑良好",
      slipScore: 0,
      overlength: 1,
      overScore: 3,
      photos: '["photo6_1.jpg","photo6_2.jpg"]',
      total: 4,
      level: "low",
      status: "reported",
      remark: "斑马线略超长但其他状况良好",
    },
    {
      taskIdx: 4,
      intersectionIdx: 7,
      inspectorIdx: 4,
      water: "积水(2cm)",
      waterScore: 2,
      wear: "中度磨损",
      wearScore: 2,
      slip: "防滑一般",
      slipScore: 2,
      overlength: 0,
      overScore: 0,
      photos: '["photo7_1.jpg"]',
      total: 6,
      level: "medium",
      status: "pending_rectify",
      remark: "综合状况一般，建议整改",
    },
  ];

  records.forEach((r, idx) => {
    const recordInfo = insertRecord.run(
      taskIds[r.taskIdx],
      intersectionIds[r.intersectionIdx],
      inspectorIds[r.inspectorIdx],
      r.water,
      r.waterScore,
      r.wear,
      r.wearScore,
      r.slip,
      r.slipScore,
      r.overlength,
      r.overScore,
      r.photos,
      r.total,
      r.level,
      r.status,
      null,
      r.remark,
      now,
      now,
    );

    if (r.level === "high" || r.level === "critical") {
      const orderNo = `WO${dayjs().format("YYYYMMDD")}${String(idx + 1).padStart(4, "0")}`;
      const orderInfo = insertWorkOrder.run(
        recordInfo.lastInsertRowid,
        orderNo,
        r.level,
        r.status === "closed" ? "closed" : "pending",
        now,
        now,
      );

      if (r.status === "closed") {
        db.prepare(
          `UPDATE work_orders SET 
           assignee = ?, rectify_content = ?, rectify_remark = ?,
           rectified_at = ?, closed_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          "整改组A",
          "重新铺设防滑斑马线，清理排水口",
          "整改验收合格",
          dayjs().subtract(2, "day").format("YYYY-MM-DD HH:mm:ss"),
          dayjs().subtract(1, "day").format("YYYY-MM-DD HH:mm:ss"),
          now,
          orderInfo.lastInsertRowid,
        );
      }
    }
  });

  const targetMainRecordId = 2;
  insertRecord.run(
    taskIds[0],
    intersectionIds[1],
    inspectorIds[1],
    "积水(2cm)",
    3,
    "严重磨损露底",
    4,
    "防滑较差",
    3,
    0,
    0,
    '["photo_dup1.jpg"]',
    10,
    "high",
    "reported",
    targetMainRecordId,
    "同一路口再次上报，路况进一步恶化",
    dayjs().subtract(1, "hour").format("YYYY-MM-DD HH:mm:ss"),
    dayjs().subtract(1, "hour").format("YYYY-MM-DD HH:mm:ss"),
  );

  db.prepare(
    `UPDATE inspection_records SET report_count = 2, updated_at = ? WHERE id = ?`,
  ).run(now, targetMainRecordId);

  console.log("数据库初始化完成！");
  console.log(`- 片区: ${areaIds.length} 个`);
  console.log(`- 巡查员: ${inspectorIds.length} 人`);
  console.log(`- 任务: ${taskIds.length} 条`);
  console.log(`- 路口: ${intersectionIds.length} 个`);
}

function init() {
  initTables();
  seedData();
  console.log("初始化脚本执行成功！");
}

if (require.main === module) {
  init();
  db.close();
}

module.exports = { db, init, initTables, seedData };
