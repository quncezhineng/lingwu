const { contextBridge } = require("electron");

const prefix = "--lingwu-api-url=";
const arg = process.argv.find((item) => item.startsWith(prefix));

contextBridge.exposeInMainWorld("__LINGWU_DESKTOP__", {
  apiUrl: arg ? arg.slice(prefix.length) : undefined,
});
