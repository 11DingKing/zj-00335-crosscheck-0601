const { db, initTables, seedData } = require("../scripts/init-db");

function initDatabase() {
  initTables();
  seedData();
}

module.exports = { db, initDatabase };
