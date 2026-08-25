const levels = { debug: 0, info: 1, warn: 2, error: 3 };

let currentLevel = "info";

export function setLogLevel(level) {
  if (levels[level] !== undefined) currentLevel = level;
}

function shouldLog(level) {
  return levels[level] >= levels[currentLevel];
}

function fmt(level, msg, meta) {
  const ts = new Date().toISOString();
  const extra = meta ? ` ${JSON.stringify(meta)}` : "";
  return `[${ts}] [${level.toUpperCase()}] ${msg}${extra}`;
}

export const logger = {
  debug(msg, meta) {
    if (shouldLog("debug")) console.log(fmt("debug", msg, meta));
  },
  info(msg, meta) {
    if (shouldLog("info")) console.log(fmt("info", msg, meta));
  },
  warn(msg, meta) {
    if (shouldLog("warn")) console.warn(fmt("warn", msg, meta));
  },
  error(msg, meta) {
    if (shouldLog("error")) console.error(fmt("error", msg, meta));
  },
};
