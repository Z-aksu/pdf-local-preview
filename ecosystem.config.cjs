const path = require("node:path")

module.exports = {
  apps: [{
    name: "pdf-open",
    script: path.join(__dirname, "bin/pdf-open.js"),
    cwd: "D:/macbit-store/超级资料",
    args: ["--no-open"],
  }],
}