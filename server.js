const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");
const { DatabaseSync } = require("node:sqlite");

const DEVICE_ICON_TYPES = new Set(["router", "switch", "firewall", "server", "access-point", "onu", "camera", "cloud", "generic"]);

function loadEnvironmentFile() {
  const envFile = path.join(__dirname, ".env");
  if (!fs.existsSync(envFile)) return;
  fs.readFileSync(envFile, "utf8").split(/\r?\n/).forEach((line) => {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]] !== undefined) return;
    process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  });
}

loadEnvironmentFile();

const PORT = Number(process.env.PORT || 3034);
const DATA_DIR = path.join(__dirname, "data");
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_FILE = path.join(DATA_DIR, "store.json");
const DATABASE_FILE = path.join(DATA_DIR, "glasssync.db");

const DEFAULT_STORE = {
  settings: {
    telegramBotToken: "",
    siteName: "GlassSync NOC",
    providerName: "Nao informado",
    internetTargets: [
      { name: "Cloudflare", host: "1.1.1.1", enabled: true },
      { name: "Google", host: "8.8.8.8", enabled: true },
    ],
    nocWall: {
      mapId: "",
      autoRotate: true,
      rotationSeconds: 45,
      slides: ["map", "services", "links"],
    },
  },
  devices: [],
  destinations: [],
  events: [],
  problems: [],
  maps: [],
  services: [],
  dashboards: [],
  alertPolicies: [],
};

const timers = new Map();
const checksInProgress = new Set();
const serverRuntime = {
  startedAt: Date.now(),
  cpuPercent: 0,
  lastCpu: null,
  connectivity: [],
  checkingConnectivity: false,
  lastConnectivityAt: null,
  publicNetwork: null,
  checkingPublicNetwork: false,
  lastPublicNetworkAt: null,
};
let database;
let store = loadStore();

function loadStore() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  initializeDatabase();
  const databaseStore = readDatabaseStore();
  if (databaseStore) return normalizeStore(databaseStore);

  let legacyStore = structuredClone(DEFAULT_STORE);
  try {
    if (fs.existsSync(DATA_FILE)) {
      legacyStore = normalizeStore({ ...structuredClone(DEFAULT_STORE), ...JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) });
    }
  } catch {
    legacyStore = structuredClone(DEFAULT_STORE);
  }
  writeDatabaseStore(legacyStore);
  return legacyStore;
}

function initializeDatabase() {
  database = new DatabaseSync(DATABASE_FILE);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS destinations (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS problems (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS maps (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS services (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS dashboards (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS alertPolicies (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
  `);
}

function parseDatabasePayload(payload) {
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

function readDatabaseStore() {
  const settingRows = database.prepare("SELECT key, value FROM settings").all();
  if (!settingRows.length) return null;
  const settings = Object.fromEntries(settingRows.map((row) => [row.key, parseDatabasePayload(row.value)]));
  const readCollection = (table) => database.prepare(`SELECT payload FROM ${table}`).all()
    .map((row) => parseDatabasePayload(row.payload)).filter(Boolean);
  return {
    settings,
    devices: readCollection("devices"),
    destinations: readCollection("destinations"),
    events: readCollection("events"),
    problems: readCollection("problems"),
    maps: readCollection("maps"),
    services: readCollection("services"),
    dashboards: readCollection("dashboards"),
    alertPolicies: readCollection("alertPolicies"),
  };
}

function writeDatabaseStore(currentStore) {
  const collections = ["devices", "destinations", "events", "problems", "maps", "services", "dashboards", "alertPolicies"];
  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec("DELETE FROM settings");
    const settingStatement = database.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
    Object.entries(currentStore.settings).forEach(([key, value]) => settingStatement.run(key, JSON.stringify(value)));
    for (const collection of collections) {
      database.exec(`DELETE FROM ${collection}`);
      const statement = database.prepare(`INSERT INTO ${collection} (id, payload) VALUES (?, ?)`);
      currentStore[collection].forEach((item) => statement.run(item.id, JSON.stringify(item)));
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function normalizeStore(data) {
  data.settings = { ...structuredClone(DEFAULT_STORE.settings), ...(data.settings || {}) };
  data.devices = Array.isArray(data.devices) ? data.devices.map(normalizeDevice) : [];
  data.destinations = Array.isArray(data.destinations) ? data.destinations : [];
  data.events = Array.isArray(data.events) ? data.events : [];
  data.problems = Array.isArray(data.problems) ? data.problems : [];
  data.maps = Array.isArray(data.maps) ? data.maps.map(normalizeMap) : [];
  data.services = Array.isArray(data.services) ? data.services.map(normalizeService) : [];
  data.dashboards = Array.isArray(data.dashboards) ? data.dashboards.map(normalizeDashboard) : [];
  data.alertPolicies = Array.isArray(data.alertPolicies) ? data.alertPolicies.map(normalizeAlertPolicy) : [];
  data.settings.internetTargets = normalizeInternetTargets(data.settings.internetTargets);
  data.settings.nocWall = normalizeNocWall(data.settings.nocWall);
  return data;
}

function normalizeInternetTargets(targets) {
  const fallback = structuredClone(DEFAULT_STORE.settings.internetTargets);
  if (!Array.isArray(targets)) return fallback;
  const cleaned = targets.map((target, index) => ({
    name: String(target?.name || `Link ${index + 1}`).trim().slice(0, 40),
    host: String(target?.host || "").trim().slice(0, 120),
    enabled: target?.enabled !== false,
  })).filter((target) => target.name && target.host && !/[\\/\s]/.test(target.host)).slice(0, 4);
  return cleaned.length ? cleaned : fallback;
}

function normalizeNocWall(wall) {
  const allowedSlides = new Set(["map", "services", "links"]);
  const slides = Array.isArray(wall?.slides) ? wall.slides.filter((slide) => allowedSlides.has(slide)) : DEFAULT_STORE.settings.nocWall.slides;
  return {
    mapId: String(wall?.mapId || "").trim().slice(0, 100),
    autoRotate: wall?.autoRotate !== false,
    rotationSeconds: Math.max(10, Math.min(900, Number(wall?.rotationSeconds) || 45)),
    slides: slides.length ? [...new Set(slides)] : ["map"],
  };
}

function normalizeDevice(device) {
  return {
    icon: "server",
    group: "Sem grupo",
    severity: "high",
    failThreshold: 1,
    successThreshold: 2,
    consecutiveFailures: 0,
    consecutiveSuccesses: 0,
    totalChecks: 0,
    successfulChecks: 0,
    failedChecks: 0,
    downtimeSeconds: 0,
    lastOfflineAt: null,
    openProblemId: null,
    maintenanceUntil: null,
    maintenanceNote: "",
    latencyMs: null,
    history: [],
    tags: [],
    location: "",
    responsible: "",
    vendor: "",
    model: "",
    linkProvider: "",
    notes: "",
    alertPolicyId: "",
    ...device,
  };
}

function normalizeService(service) {
  return {
    id: service.id || createId("svc"),
    name: String(service.name || "Servico").trim() || "Servico",
    description: String(service.description || "").trim().slice(0, 240),
    severity: ["info", "warning", "average", "high", "disaster"].includes(service.severity) ? service.severity : "high",
    deviceIds: Array.isArray(service.deviceIds) ? service.deviceIds.map(String) : [],
    tags: Array.isArray(service.tags) ? service.tags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 12) : [],
    enabled: service.enabled !== false,
    createdAt: service.createdAt || nowIso(),
    updatedAt: service.updatedAt || nowIso(),
  };
}

function normalizeDashboard(dashboard) {
  const allowedWidgets = new Set(["summary", "server", "problems", "hosts", "groups", "services", "events", "maps"]);
  const widgets = Array.isArray(dashboard.widgets) ? dashboard.widgets.filter((widget) => allowedWidgets.has(widget)) : ["summary", "server", "problems", "hosts"];
  return {
    id: dashboard.id || createId("dsh"),
    name: String(dashboard.name || "Painel NOC").trim() || "Painel NOC",
    widgets: widgets.length ? [...new Set(widgets)] : ["summary"],
    rotationSeconds: Math.max(0, Math.min(3600, Number(dashboard.rotationSeconds) || 0)),
    createdAt: dashboard.createdAt || nowIso(),
    updatedAt: dashboard.updatedAt || nowIso(),
  };
}

function normalizeAlertPolicy(policy) {
  return {
    id: policy.id || createId("pol"),
    name: String(policy.name || "Politica de alerta").trim() || "Politica de alerta",
    repeatMinutes: Math.max(0, Math.min(1440, Number(policy.repeatMinutes) || 0)),
    escalateAfterMinutes: Math.max(0, Math.min(10080, Number(policy.escalateAfterMinutes) || 0)),
    enabled: policy.enabled !== false,
    createdAt: policy.createdAt || nowIso(),
    updatedAt: policy.updatedAt || nowIso(),
  };
}

function normalizeMap(map) {
  const nodes = Array.isArray(map.nodes) ? map.nodes : [];
  const nodeIds = new Set(nodes.map((node) => node.id));
  return {
    id: map.id || createId("map"),
    name: String(map.name || "Topologia").trim() || "Topologia",
    width: Math.max(900, Number(map.width) || 1400),
    height: Math.max(600, Number(map.height) || 820),
    nodes: nodes.map((node) => ({
      id: node.id || createId("node"),
      deviceId: String(node.deviceId || ""),
      x: Math.max(0, Math.round(Number(node.x) || 60)),
      y: Math.max(0, Math.round(Number(node.y) || 60)),
    })).filter((node) => node.deviceId),
    links: (Array.isArray(map.links) ? map.links : []).map((link) => ({
      id: link.id || createId("link"),
      fromNodeId: String(link.fromNodeId || ""),
      toNodeId: String(link.toNodeId || ""),
      label: String(link.label || "").trim().slice(0, 80),
    })).filter((link) => nodeIds.has(link.fromNodeId) && nodeIds.has(link.toNodeId) && link.fromNodeId !== link.toNodeId),
    createdAt: map.createdAt || nowIso(),
    updatedAt: map.updatedAt || nowIso(),
  };
}

function saveStore() {
  writeDatabaseStore(store);
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function publicDevice(device) {
  const { timerStartedAt, ...safeDevice } = device;
  return {
    ...safeDevice,
    inMaintenance: isInMaintenance(device),
  };
}

function isInMaintenance(device, reference = Date.now()) {
  if (!device.maintenanceUntil) return false;
  const end = new Date(device.maintenanceUntil).getTime();
  return Number.isFinite(end) && end > reference;
}

function addEvent(type, message, deviceId = null, severity = "info") {
  const event = {
    id: createId("evt"),
    type,
    severity,
    message,
    deviceId,
    createdAt: nowIso(),
  };
  store.events.unshift(event);
  store.events = store.events.slice(0, 200);
  saveStore();
  return event;
}

function sanitizeDevice(input) {
  const name = String(input.name || "").trim();
  const ip = String(input.ip || "").trim();
  const group = String(input.group || "Sem grupo").trim() || "Sem grupo";
  const severity = ["info", "warning", "average", "high", "disaster"].includes(input.severity)
    ? input.severity
    : "high";
  const intervalSeconds = Number(input.intervalSeconds);
  const failThreshold = Number(input.failThreshold || 1);
  const successThreshold = Number(input.successThreshold || 2);
  const icon = DEVICE_ICON_TYPES.has(input.icon) ? input.icon : "server";
  const maintenanceUntil = input.maintenanceUntil ? new Date(input.maintenanceUntil) : null;

  if (!name) throw new Error("Informe o nome do dispositivo.");
  if (!ip) throw new Error("Informe o IP ou host do dispositivo.");
  if (!Number.isFinite(intervalSeconds) || intervalSeconds < 5) {
    throw new Error("O intervalo minimo e de 5 segundos.");
  }

  return {
    name,
    ip,
    icon,
    group,
    severity,
    intervalSeconds: Math.round(intervalSeconds),
    failThreshold: Number.isFinite(failThreshold) && failThreshold > 0 ? Math.round(failThreshold) : 1,
    successThreshold: Number.isFinite(successThreshold) && successThreshold > 0 ? Math.round(successThreshold) : 2,
    destinationIds: Array.isArray(input.destinationIds) ? input.destinationIds : [],
    enabled: input.enabled !== false,
    maintenanceUntil: maintenanceUntil && Number.isFinite(maintenanceUntil.getTime())
      ? maintenanceUntil.toISOString()
      : null,
    maintenanceNote: String(input.maintenanceNote || "").trim().slice(0, 160),
    tags: Array.isArray(input.tags) ? input.tags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 12) : [],
    location: String(input.location || "").trim().slice(0, 120),
    responsible: String(input.responsible || "").trim().slice(0, 100),
    vendor: String(input.vendor || "").trim().slice(0, 80),
    model: String(input.model || "").trim().slice(0, 100),
    linkProvider: String(input.linkProvider || "").trim().slice(0, 100),
    notes: String(input.notes || "").trim().slice(0, 1000),
    alertPolicyId: String(input.alertPolicyId || "").trim().slice(0, 100),
  };
}

function sanitizeService(input) {
  const name = String(input.name || "").trim().slice(0, 100);
  if (!name) throw new Error("Informe o nome do servico.");
  return normalizeService({
    name,
    description: input.description,
    severity: input.severity,
    deviceIds: Array.isArray(input.deviceIds) ? input.deviceIds.filter((id) => store.devices.some((device) => device.id === id)) : [],
    tags: Array.isArray(input.tags) ? input.tags : [],
    enabled: input.enabled !== false,
  });
}

function sanitizeDashboard(input) {
  const name = String(input.name || "").trim().slice(0, 100);
  if (!name) throw new Error("Informe o nome do painel.");
  return normalizeDashboard({ name, widgets: input.widgets, rotationSeconds: input.rotationSeconds });
}

function sanitizeAlertPolicy(input) {
  const name = String(input.name || "").trim().slice(0, 100);
  if (!name) throw new Error("Informe o nome da politica.");
  return normalizeAlertPolicy({
    name,
    repeatMinutes: input.repeatMinutes,
    escalateAfterMinutes: input.escalateAfterMinutes,
    enabled: input.enabled !== false,
  });
}

function sanitizeDestination(input) {
  const name = String(input.name || "").trim();
  const telegramChatId = String(input.telegramChatId || "").trim();

  if (!name) throw new Error("Informe o nome do destino.");
  if (!telegramChatId) throw new Error("Informe o chat ID do Telegram.");

  return {
    name,
    telegramChatId,
    enabled: input.enabled !== false,
  };
}

function pingHost(host, timeoutMs = 4000) {
  const args = process.platform === "win32"
    ? ["-n", "1", "-w", String(timeoutMs), host]
    : ["-c", "1", "-W", String(Math.ceil(timeoutMs / 1000)), host];

  return new Promise((resolve) => {
    execFile("ping", args, { timeout: timeoutMs + 1000 }, (error, stdout = "", stderr = "") => {
      const output = `${stdout}\n${stderr}`;
      resolve({
        success: isSuccessfulPing(output),
        latencyMs: getPingLatency(output),
      });
    });
  });
}

function sampleServerCpu() {
  const snapshot = os.cpus().reduce((total, cpu) => ({
    idle: total.idle + cpu.times.idle,
    total: total.total + Object.values(cpu.times).reduce((sum, value) => sum + value, 0),
  }), { idle: 0, total: 0 });
  if (serverRuntime.lastCpu) {
    const totalDelta = snapshot.total - serverRuntime.lastCpu.total;
    const idleDelta = snapshot.idle - serverRuntime.lastCpu.idle;
    if (totalDelta > 0) serverRuntime.cpuPercent = Math.round((1 - idleDelta / totalDelta) * 100);
  }
  serverRuntime.lastCpu = snapshot;
}

async function sampleServerConnectivity() {
  if (serverRuntime.checkingConnectivity) return;
  serverRuntime.checkingConnectivity = true;
  try {
    const targets = store.settings.internetTargets.filter((target) => target.enabled);
    const results = await Promise.all(targets.map(async (target) => ({ ...target, ...(await pingHost(target.host, 3500)) })));
    const previousByHost = new Map(serverRuntime.connectivity.map((item) => [item.host, item]));
    serverRuntime.connectivity = results.map((result) => ({
      name: result.name,
      host: result.host,
      online: result.success,
      latencyMs: result.latencyMs,
      checkedAt: nowIso(),
      history: [{ online: result.success, latencyMs: result.latencyMs, checkedAt: nowIso() }, ...(previousByHost.get(result.host)?.history || [])].slice(0, 720),
    }));
    serverRuntime.lastConnectivityAt = nowIso();
  } finally {
    serverRuntime.checkingConnectivity = false;
  }
}

function requestJson(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { timeout: timeoutMs, headers: { "User-Agent": "GlassSync-NOC/1.0" } }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => {
        if (response.statusCode < 200 || response.statusCode >= 300) return reject(new Error("Servico de IP indisponivel."));
        try { resolve(JSON.parse(body)); } catch { reject(new Error("Resposta de IP invalida.")); }
      });
    });
    request.on("error", reject);
    request.on("timeout", () => { request.destroy(); reject(new Error("Consulta de IP expirou.")); });
  });
}

async function samplePublicNetwork() {
  if (serverRuntime.checkingPublicNetwork) return;
  serverRuntime.checkingPublicNetwork = true;
  try {
    const [result, ipv4Result] = await Promise.all([
      requestJson("https://ipwho.is/"),
      requestJson("https://api4.ipify.org?format=json").catch(() => null),
    ]);
    if (!result.success || !result.ip) throw new Error("IP publico nao identificado.");
    serverRuntime.publicNetwork = {
      ip: result.ip,
      ipv4: ipv4Result?.ip || (result.type === "IPv4" ? result.ip : ""),
      ipv6: result.type === "IPv6" ? result.ip : "",
      provider: String(result.connection?.isp || result.connection?.org || "Nao identificado").slice(0, 120),
      organization: String(result.connection?.org || "").slice(0, 120),
      city: String(result.city || "").slice(0, 80),
      region: String(result.region || "").slice(0, 80),
      country: String(result.country || "").slice(0, 80),
      checkedAt: nowIso(),
    };
    serverRuntime.lastPublicNetworkAt = nowIso();
  } catch (error) {
    serverRuntime.publicNetwork = {
      ...(serverRuntime.publicNetwork || {}),
      error: error.message,
      checkedAt: nowIso(),
    };
  } finally {
    serverRuntime.checkingPublicNetwork = false;
  }
}

function buildServerStatus() {
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  const interfaces = Object.values(os.networkInterfaces()).flat().filter((item) => item && item.family === "IPv4" && !item.internal);
  return {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    uptimeSeconds: os.uptime(),
    processUptimeSeconds: Math.round(process.uptime()),
    cpuPercent: serverRuntime.cpuPercent,
    cpuCores: os.cpus().length,
    memoryTotalBytes: totalMemory,
    memoryUsedBytes: totalMemory - freeMemory,
    memoryPercent: Math.round(((totalMemory - freeMemory) / totalMemory) * 100),
    localAddresses: interfaces.map((item) => item.address),
    publicNetwork: serverRuntime.publicNetwork,
    providerName: serverRuntime.publicNetwork?.provider || store.settings.providerName || "Nao informado",
    connectivity: serverRuntime.connectivity,
    lastConnectivityAt: serverRuntime.lastConnectivityAt,
  };
}

function getPingLatency(output) {
  const match = output.match(/(?:time|tempo)[=<]\s?(\d+(?:[.,]\d+)?)\s?ms/i);
  if (!match) return null;
  const value = Number(match[1].replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

function isSuccessfulPing(output) {
  const text = output.toLowerCase();
  const hasRealReply = /\bttl[=\s]\d+/i.test(output)
    || /\btime[=<]\s?\d+(\.\d+)?\s?ms/i.test(output)
    || /\btempo[=<]\s?\d+(\.\d+)?\s?ms/i.test(output);
  const hasFailureText = [
    "inacess",
    "unreachable",
    "esgotado",
    "timed out",
    "tempo limite",
    "100% de",
    "100% loss",
    "could not find host",
    "host desconhecido",
    "transmit failed",
    "falha",
  ].some((pattern) => text.includes(pattern));

  return hasRealReply && !hasFailureText;
}

async function checkDevice(deviceId) {
  if (checksInProgress.has(deviceId)) return { skipped: true };
  const device = store.devices.find((item) => item.id === deviceId);
  if (!device || !device.enabled) return { skipped: true };

  checksInProgress.add(deviceId);
  try {
    Object.assign(device, normalizeDevice(device));
    device.successThreshold = Math.max(2, Number(device.successThreshold || 2));
    const checkedAt = nowIso();
    const previousStatus = device.status;
    const result = await pingHost(device.ip);
    const pingSucceeded = result.success;

    device.totalChecks += 1;
    if (pingSucceeded) {
      device.successfulChecks += 1;
      device.consecutiveSuccesses += 1;
      device.consecutiveFailures = 0;
    } else {
      device.failedChecks += 1;
      device.consecutiveFailures += 1;
      device.consecutiveSuccesses = 0;
    }

    const online = pingSucceeded && (
      previousStatus !== "offline" || device.consecutiveSuccesses >= device.successThreshold
    );

    device.lastCheckedAt = checkedAt;
    device.status = online ? "online" : "offline";
    device.latencyMs = result.latencyMs;
    device.latencyLabel = online
      ? result.latencyMs === null ? "respondendo" : `${result.latencyMs} ms`
      : pingSucceeded
        ? "aguardando confirmacao de recuperacao"
        : "sem resposta";
    device.history.unshift({
      status: device.status,
      checkedAt,
      latencyMs: result.latencyMs,
    });
    device.history = device.history.slice(0, 720);

    if (online && device.openProblemId) {
      const problem = store.problems.find((item) => item.id === device.openProblemId && item.status === "open");
      if (problem) {
        problem.status = "resolved";
        problem.resolvedAt = checkedAt;
        problem.durationSeconds = Math.max(0, Math.round((new Date(checkedAt) - new Date(problem.startedAt)) / 1000));
        device.downtimeSeconds += problem.durationSeconds;
      }
      device.openProblemId = null;
    }

    if (!online && !device.openProblemId && !isInMaintenance(device) && device.consecutiveFailures >= device.failThreshold) {
    const problem = {
      id: createId("prb"),
      deviceId: device.id,
      deviceName: device.name,
      ip: device.ip,
      group: device.group,
      severity: device.severity,
      status: "open",
      message: `${device.name} (${device.ip}) esta sem resposta.`,
      startedAt: checkedAt,
      resolvedAt: null,
      durationSeconds: null,
      acknowledgedAt: null,
      acknowledgedBy: null,
      lastNotifiedAt: checkedAt,
      reminderCount: 0,
    };
      store.problems.unshift(problem);
      store.problems = store.problems.slice(0, 300);
      device.openProblemId = problem.id;
      device.lastOfflineAt = checkedAt;
      addEvent("problem", problem.message, device.id, device.severity);
      await notifyDevice(device, `PROBLEMA ${severityLabel(device.severity)}\n${problem.message}`);
    } else if (previousStatus && previousStatus !== device.status) {
      const message = online
        ? `${device.name} (${device.ip}) voltou a responder.`
        : `${device.name} (${device.ip}) parou de responder.`;
      addEvent(device.status, message, device.id, online ? "info" : device.severity);
      if (online && !isInMaintenance(device)) await notifyDevice(device, `RECUPERADO\n${message}`);
    }

    device.previousStatus = device.status;
    device.lastChangedAt = previousStatus !== device.status ? checkedAt : device.lastChangedAt;
    saveStore();
    return publicDevice(device);
  } finally {
    checksInProgress.delete(deviceId);
  }
}

function severityLabel(severity) {
  return {
    info: "INFORMATIVO",
    warning: "AVISO",
    average: "MEDIO",
    high: "ALTO",
    disaster: "DESASTRE",
  }[severity] || "ALTO";
}

function buildMetrics() {
  const total = store.devices.length;
  const enabled = store.devices.filter((device) => device.enabled).length;
  const online = store.devices.filter((device) => device.status === "online").length;
  const maintenance = store.devices.filter((device) => isInMaintenance(device)).length;
  const offline = store.devices.filter((device) => device.status === "offline" && !isInMaintenance(device)).length;
  const openProblems = store.problems.filter((problem) => problem.status === "open");
  const totalChecks = store.devices.reduce((sum, device) => sum + (device.totalChecks || 0), 0);
  const successfulChecks = store.devices.reduce((sum, device) => sum + (device.successfulChecks || 0), 0);
  return {
    total,
    enabled,
    online,
    offline,
    maintenance,
    openProblems: openProblems.length,
    availability: totalChecks ? Math.round((successfulChecks / totalChecks) * 100) : 0,
    groups: [...new Set(store.devices.map((device) => device.group || "Sem grupo"))].sort(),
  };
}

function groupSummary() {
  const groups = new Map();
  for (const device of store.devices) {
    const name = device.group || "Sem grupo";
    const group = groups.get(name) || { name, total: 0, online: 0, offline: 0, maintenance: 0, availability: 0 };
    group.total += 1;
    if (isInMaintenance(device)) group.maintenance += 1;
    else if (device.status === "online") group.online += 1;
    else if (device.status === "offline") group.offline += 1;
    group.availability += device.totalChecks ? device.successfulChecks / device.totalChecks : 0;
    groups.set(name, group);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    availability: group.total ? Math.round((group.availability / group.total) * 100) : 0,
  })).sort((a, b) => b.offline - a.offline || a.name.localeCompare(b.name));
}

function buildServices() {
  return store.services.map((service) => {
    const devices = store.devices.filter((device) => service.deviceIds.includes(device.id));
    const impacted = devices.filter((device) => device.status === "offline" && !isInMaintenance(device));
    const unknown = devices.filter((device) => device.status === "unknown");
    const totalChecks = devices.reduce((sum, device) => sum + (device.totalChecks || 0), 0);
    const successfulChecks = devices.reduce((sum, device) => sum + (device.successfulChecks || 0), 0);
    return {
      ...service,
      hostCount: devices.length,
      impactedHostIds: impacted.map((device) => device.id),
      availability: totalChecks ? Math.round((successfulChecks / totalChecks) * 100) : 0,
      status: !service.enabled ? "paused" : impacted.length ? "offline" : unknown.length ? "unknown" : "online",
    };
  });
}

async function notifyDevice(device, message) {
  const token = store.settings.telegramBotToken;
  if (!token) return;

  const destinations = store.destinations.filter((destination) => (
    destination.enabled && device.destinationIds.includes(destination.id)
  ));

  await Promise.all(destinations.map((destination) => sendTelegram(token, destination.telegramChatId, message)));
}

async function sendProblemReminders() {
  const now = Date.now();
  let changed = false;
  for (const problem of store.problems.filter((item) => item.status === "open")) {
    const device = store.devices.find((item) => item.id === problem.deviceId);
    const policy = store.alertPolicies.find((item) => item.id === device?.alertPolicyId && item.enabled);
    if (!device || !policy || !policy.repeatMinutes || isInMaintenance(device)) continue;
    const lastNotice = new Date(problem.lastNotifiedAt || problem.startedAt).getTime();
    if (now - lastNotice < policy.repeatMinutes * 60_000) continue;
    const ageMinutes = Math.max(1, Math.round((now - new Date(problem.startedAt).getTime()) / 60_000));
    const escalation = policy.escalateAfterMinutes && ageMinutes >= policy.escalateAfterMinutes;
    await notifyDevice(device, `${escalation ? "ESCALADO" : "LEMBRETE"} ${severityLabel(device.severity)}\n${problem.message}\nIncidente aberto ha ${ageMinutes} min.`);
    problem.lastNotifiedAt = nowIso();
    problem.reminderCount = (problem.reminderCount || 0) + 1;
    changed = true;
  }
  if (changed) saveStore();
}

function sendTelegram(token, chatId, text) {
  const body = JSON.stringify({
    chat_id: chatId,
    text: `GlassSync Monitor\n${text}`,
  });

  const options = {
    hostname: "api.telegram.org",
    path: `/bot${token}/sendMessage`,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
    },
    timeout: 8000,
  };

  return new Promise((resolve) => {
    const request = https.request(options, (response) => {
      response.resume();
      response.on("end", resolve);
    });
    request.on("error", resolve);
    request.on("timeout", () => {
      request.destroy();
      resolve();
    });
    request.write(body);
    request.end();
  });
}

function restartDeviceTimer(device) {
  if (timers.has(device.id)) clearInterval(timers.get(device.id));
  if (!device.enabled) return;

  checkDevice(device.id);
  const timer = setInterval(() => checkDevice(device.id), device.intervalSeconds * 1000);
  timers.set(device.id, timer);
}

function restartAllTimers() {
  for (const timer of timers.values()) clearInterval(timer);
  timers.clear();
  store.devices.forEach(restartDeviceTimer);
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("Requisicao muito grande."));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("JSON invalido."));
      }
    });
  });
}

async function handleApi(request, response, pathname) {
  try {
    if (request.method === "GET" && pathname === "/api/state") {
      sendJson(response, 200, {
        settings: {
          hasTelegramToken: Boolean(store.settings.telegramBotToken),
          siteName: store.settings.siteName,
          providerName: store.settings.providerName,
          internetTargets: store.settings.internetTargets,
          nocWall: store.settings.nocWall,
        },
        devices: store.devices.map(publicDevice),
        destinations: store.destinations,
        events: store.events,
        problems: store.problems,
        maps: store.maps,
        services: buildServices(),
        dashboards: store.dashboards,
        alertPolicies: store.alertPolicies,
        server: buildServerStatus(),
        metrics: buildMetrics(),
        groups: groupSummary(),
      });
      return;
    }

    if (request.method === "PUT" && pathname === "/api/settings") {
      const input = await readBody(request);
      const telegramBotToken = String(input.telegramBotToken || "").trim();
      if (telegramBotToken) store.settings.telegramBotToken = telegramBotToken;
      store.settings.siteName = String(input.siteName || DEFAULT_STORE.settings.siteName).trim().slice(0, 60)
        || DEFAULT_STORE.settings.siteName;
      store.settings.providerName = String(input.providerName || "Nao informado").trim().slice(0, 100) || "Nao informado";
      store.settings.internetTargets = normalizeInternetTargets(input.internetTargets);
      store.settings.nocWall = normalizeNocWall(input.nocWall);
      saveStore();
      sampleServerConnectivity();
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === "POST" && pathname === "/api/devices") {
      const device = {
        id: createId("dev"),
        ...sanitizeDevice(await readBody(request)),
        status: "unknown",
        previousStatus: null,
        lastCheckedAt: null,
        lastChangedAt: null,
        latencyLabel: "aguardando",
        createdAt: nowIso(),
      };
      Object.assign(device, normalizeDevice(device));
      store.devices.push(device);
      saveStore();
      restartDeviceTimer(device);
      sendJson(response, 201, publicDevice(device));
      return;
    }

    const deviceMatch = pathname.match(/^\/api\/devices\/([^/]+)$/);
    const deviceCheckMatch = pathname.match(/^\/api\/devices\/([^/]+)\/check$/);
    if (deviceCheckMatch && request.method === "POST") {
      const device = store.devices.find((item) => item.id === deviceCheckMatch[1]);
      if (!device) throw new Error("Dispositivo nao encontrado.");
      if (!device.enabled) throw new Error("Ative o dispositivo antes de executar um teste.");
      const checked = await checkDevice(device.id);
      sendJson(response, 200, checked || publicDevice(device));
      return;
    }

    if (deviceMatch && request.method === "PUT") {
      const device = store.devices.find((item) => item.id === deviceMatch[1]);
      if (!device) throw new Error("Dispositivo nao encontrado.");
      Object.assign(device, sanitizeDevice(await readBody(request)));
      saveStore();
      restartDeviceTimer(device);
      sendJson(response, 200, publicDevice(device));
      return;
    }

    const acknowledgeMatch = pathname.match(/^\/api\/problems\/([^/]+)\/acknowledge$/);
    if (acknowledgeMatch && request.method === "POST") {
      const problem = store.problems.find((item) => item.id === acknowledgeMatch[1]);
      if (!problem) throw new Error("Problema nao encontrado.");
      if (problem.status !== "open") throw new Error("Este problema ja foi resolvido.");
      if (!problem.acknowledgedAt) {
        const input = await readBody(request);
        problem.acknowledgedAt = nowIso();
        problem.acknowledgedBy = String(input.by || "Operador NOC").trim().slice(0, 60) || "Operador NOC";
        addEvent("acknowledged", `${problem.deviceName}: problema reconhecido por ${problem.acknowledgedBy}.`, problem.deviceId, "info");
        saveStore();
      }
      sendJson(response, 200, problem);
      return;
    }

    if (deviceMatch && request.method === "DELETE") {
      const index = store.devices.findIndex((item) => item.id === deviceMatch[1]);
      if (index === -1) throw new Error("Dispositivo nao encontrado.");
      const [device] = store.devices.splice(index, 1);
      if (timers.has(device.id)) clearInterval(timers.get(device.id));
      timers.delete(device.id);
      store.problems.forEach((problem) => {
        if (problem.deviceId === device.id && problem.status === "open") {
          problem.status = "resolved";
          problem.resolvedAt = nowIso();
        }
      });
      store.maps.forEach((map) => {
        const removedNodeIds = map.nodes.filter((node) => node.deviceId === device.id).map((node) => node.id);
        map.nodes = map.nodes.filter((node) => node.deviceId !== device.id);
        map.links = map.links.filter((link) => !removedNodeIds.includes(link.fromNodeId) && !removedNodeIds.includes(link.toNodeId));
        map.updatedAt = nowIso();
      });
      store.services.forEach((service) => {
        service.deviceIds = service.deviceIds.filter((id) => id !== device.id);
        service.updatedAt = nowIso();
      });
      saveStore();
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === "POST" && pathname === "/api/destinations") {
      const destination = {
        id: createId("dst"),
        ...sanitizeDestination(await readBody(request)),
        createdAt: nowIso(),
      };
      store.destinations.push(destination);
      saveStore();
      sendJson(response, 201, destination);
      return;
    }

    const destinationMatch = pathname.match(/^\/api\/destinations\/([^/]+)$/);
    if (destinationMatch && request.method === "PUT") {
      const destination = store.destinations.find((item) => item.id === destinationMatch[1]);
      if (!destination) throw new Error("Destino nao encontrado.");
      Object.assign(destination, sanitizeDestination(await readBody(request)));
      saveStore();
      sendJson(response, 200, destination);
      return;
    }

    if (destinationMatch && request.method === "DELETE") {
      const index = store.destinations.findIndex((item) => item.id === destinationMatch[1]);
      if (index === -1) throw new Error("Destino nao encontrado.");
      const [destination] = store.destinations.splice(index, 1);
      store.devices.forEach((device) => {
        device.destinationIds = device.destinationIds.filter((id) => id !== destination.id);
      });
      saveStore();
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === "POST" && pathname === "/api/services") {
      const service = { id: createId("svc"), ...sanitizeService(await readBody(request)), createdAt: nowIso(), updatedAt: nowIso() };
      store.services.push(service);
      saveStore();
      sendJson(response, 201, service);
      return;
    }

    const serviceMatch = pathname.match(/^\/api\/services\/([^/]+)$/);
    if (serviceMatch && request.method === "PUT") {
      const service = store.services.find((item) => item.id === serviceMatch[1]);
      if (!service) throw new Error("Servico nao encontrado.");
      Object.assign(service, sanitizeService(await readBody(request)), { id: service.id, createdAt: service.createdAt, updatedAt: nowIso() });
      saveStore();
      sendJson(response, 200, service);
      return;
    }

    if (serviceMatch && request.method === "DELETE") {
      const index = store.services.findIndex((item) => item.id === serviceMatch[1]);
      if (index === -1) throw new Error("Servico nao encontrado.");
      store.services.splice(index, 1);
      saveStore();
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === "POST" && pathname === "/api/dashboards") {
      const dashboard = { id: createId("dsh"), ...sanitizeDashboard(await readBody(request)), createdAt: nowIso(), updatedAt: nowIso() };
      store.dashboards.push(dashboard);
      saveStore();
      sendJson(response, 201, dashboard);
      return;
    }

    const dashboardMatch = pathname.match(/^\/api\/dashboards\/([^/]+)$/);
    if (dashboardMatch && request.method === "PUT") {
      const dashboard = store.dashboards.find((item) => item.id === dashboardMatch[1]);
      if (!dashboard) throw new Error("Painel nao encontrado.");
      Object.assign(dashboard, sanitizeDashboard(await readBody(request)), { id: dashboard.id, createdAt: dashboard.createdAt, updatedAt: nowIso() });
      saveStore();
      sendJson(response, 200, dashboard);
      return;
    }

    if (dashboardMatch && request.method === "DELETE") {
      const index = store.dashboards.findIndex((item) => item.id === dashboardMatch[1]);
      if (index === -1) throw new Error("Painel nao encontrado.");
      store.dashboards.splice(index, 1);
      saveStore();
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === "POST" && pathname === "/api/alert-policies") {
      const policy = { id: createId("pol"), ...sanitizeAlertPolicy(await readBody(request)), createdAt: nowIso(), updatedAt: nowIso() };
      store.alertPolicies.push(policy);
      saveStore();
      sendJson(response, 201, policy);
      return;
    }

    const policyMatch = pathname.match(/^\/api\/alert-policies\/([^/]+)$/);
    if (policyMatch && request.method === "PUT") {
      const policy = store.alertPolicies.find((item) => item.id === policyMatch[1]);
      if (!policy) throw new Error("Politica nao encontrada.");
      Object.assign(policy, sanitizeAlertPolicy(await readBody(request)), { id: policy.id, createdAt: policy.createdAt, updatedAt: nowIso() });
      saveStore();
      sendJson(response, 200, policy);
      return;
    }

    if (policyMatch && request.method === "DELETE") {
      const index = store.alertPolicies.findIndex((item) => item.id === policyMatch[1]);
      if (index === -1) throw new Error("Politica nao encontrada.");
      const [policy] = store.alertPolicies.splice(index, 1);
      store.devices.forEach((device) => { if (device.alertPolicyId === policy.id) device.alertPolicyId = ""; });
      saveStore();
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === "POST" && pathname === "/api/maps") {
      const input = await readBody(request);
      const name = String(input.name || "").trim().slice(0, 60);
      if (!name) throw new Error("Informe o nome do mapa.");
      const map = normalizeMap({
        id: createId("map"),
        name,
        nodes: [],
        links: [],
        createdAt: nowIso(),
        updatedAt: nowIso(),
      });
      store.maps.push(map);
      saveStore();
      sendJson(response, 201, map);
      return;
    }

    const mapMatch = pathname.match(/^\/api\/maps\/([^/]+)$/);
    if (mapMatch && request.method === "PUT") {
      const map = store.maps.find((item) => item.id === mapMatch[1]);
      if (!map) throw new Error("Mapa nao encontrado.");
      const input = await readBody(request);
      const name = String(input.name || map.name).trim().slice(0, 60);
      if (!name) throw new Error("Informe o nome do mapa.");
      map.name = name;
      map.updatedAt = nowIso();
      saveStore();
      sendJson(response, 200, map);
      return;
    }

    if (mapMatch && request.method === "DELETE") {
      const index = store.maps.findIndex((item) => item.id === mapMatch[1]);
      if (index === -1) throw new Error("Mapa nao encontrado.");
      store.maps.splice(index, 1);
      saveStore();
      sendJson(response, 200, { ok: true });
      return;
    }

    const mapNodesMatch = pathname.match(/^\/api\/maps\/([^/]+)\/nodes$/);
    if (mapNodesMatch && request.method === "POST") {
      const map = store.maps.find((item) => item.id === mapNodesMatch[1]);
      if (!map) throw new Error("Mapa nao encontrado.");
      const input = await readBody(request);
      const device = store.devices.find((item) => item.id === input.deviceId);
      if (!device) throw new Error("Host nao encontrado.");
      if (map.nodes.some((node) => node.deviceId === device.id)) throw new Error("Este host ja esta no mapa.");
      const node = {
        id: createId("node"),
        deviceId: device.id,
        x: 60 + (map.nodes.length % 5) * 230,
        y: 70 + (Math.floor(map.nodes.length / 5) % 4) * 150,
      };
      map.nodes.push(node);
      map.updatedAt = nowIso();
      saveStore();
      sendJson(response, 201, node);
      return;
    }

    const mapNodeMatch = pathname.match(/^\/api\/maps\/([^/]+)\/nodes\/([^/]+)$/);
    if (mapNodeMatch && request.method === "PUT") {
      const map = store.maps.find((item) => item.id === mapNodeMatch[1]);
      const node = map?.nodes.find((item) => item.id === mapNodeMatch[2]);
      if (!map || !node) throw new Error("Host do mapa nao encontrado.");
      const input = await readBody(request);
      const x = Number(input.x);
      const y = Number(input.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Posicao do host invalida.");
      node.x = Math.min(map.width - 190, Math.max(0, Math.round(x)));
      node.y = Math.min(map.height - 90, Math.max(0, Math.round(y)));
      map.updatedAt = nowIso();
      saveStore();
      sendJson(response, 200, node);
      return;
    }

    if (mapNodeMatch && request.method === "DELETE") {
      const map = store.maps.find((item) => item.id === mapNodeMatch[1]);
      if (!map) throw new Error("Mapa nao encontrado.");
      const index = map.nodes.findIndex((item) => item.id === mapNodeMatch[2]);
      if (index === -1) throw new Error("Host do mapa nao encontrado.");
      const [node] = map.nodes.splice(index, 1);
      map.links = map.links.filter((link) => link.fromNodeId !== node.id && link.toNodeId !== node.id);
      map.updatedAt = nowIso();
      saveStore();
      sendJson(response, 200, { ok: true });
      return;
    }

    const mapLinksMatch = pathname.match(/^\/api\/maps\/([^/]+)\/links$/);
    if (mapLinksMatch && request.method === "POST") {
      const map = store.maps.find((item) => item.id === mapLinksMatch[1]);
      if (!map) throw new Error("Mapa nao encontrado.");
      const input = await readBody(request);
      const fromNodeId = String(input.fromNodeId || "");
      const toNodeId = String(input.toNodeId || "");
      if (fromNodeId === toNodeId || !map.nodes.some((node) => node.id === fromNodeId) || !map.nodes.some((node) => node.id === toNodeId)) {
        throw new Error("Selecione dois hosts validos para criar a ligacao.");
      }
      if (map.links.some((link) => (link.fromNodeId === fromNodeId && link.toNodeId === toNodeId) || (link.fromNodeId === toNodeId && link.toNodeId === fromNodeId))) {
        throw new Error("Esta ligacao ja existe.");
      }
      const link = { id: createId("link"), fromNodeId, toNodeId, label: String(input.label || "").trim().slice(0, 80) };
      map.links.push(link);
      map.updatedAt = nowIso();
      saveStore();
      sendJson(response, 201, link);
      return;
    }

    const mapLinkMatch = pathname.match(/^\/api\/maps\/([^/]+)\/links\/([^/]+)$/);
    if (mapLinkMatch && request.method === "DELETE") {
      const map = store.maps.find((item) => item.id === mapLinkMatch[1]);
      if (!map) throw new Error("Mapa nao encontrado.");
      const index = map.links.findIndex((item) => item.id === mapLinkMatch[2]);
      if (index === -1) throw new Error("Ligacao nao encontrada.");
      map.links.splice(index, 1);
      map.updatedAt = nowIso();
      saveStore();
      sendJson(response, 200, { ok: true });
      return;
    }

    sendJson(response, 404, { error: "Rota nao encontrada." });
  } catch (error) {
    sendJson(response, 400, { error: error.message || "Erro inesperado." });
  }
}

function serveStatic(request, response, pathname) {
  const requestedPath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, requestedPath));

  if (!filePath.startsWith(PUBLIC_DIR)) {
    response.writeHead(403);
    response.end();
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404);
      response.end("Arquivo nao encontrado.");
      return;
    }

    const extension = path.extname(filePath);
    const types = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".svg": "image/svg+xml",
    };
    response.writeHead(200, { "Content-Type": types[extension] || "application/octet-stream" });
    response.end(data);
  });
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  if (url.pathname.startsWith("/api/")) {
    handleApi(request, response, url.pathname);
    return;
  }
  serveStatic(request, response, url.pathname);
});

restartAllTimers();
sampleServerCpu();
sampleServerConnectivity();
samplePublicNetwork();
setInterval(sampleServerCpu, 5000);
setInterval(sampleServerConnectivity, 60_000);
setInterval(samplePublicNetwork, 15 * 60_000);
setInterval(() => { sendProblemReminders().catch(() => {}); }, 60_000);

server.listen(PORT, () => {
  console.log(`GlassSync Monitor rodando em http://localhost:${PORT}`);
});
