let state = {
  devices: [],
  destinations: [],
  events: [],
  problems: [],
  maps: [],
  services: [],
  dashboards: [],
  alertPolicies: [],
  server: {},
  groups: [],
  metrics: {},
  settings: {},
};

let isLoading = false;
let activeMapId = "";
let selectedMapNodeIds = [];
let selectedMapLinkId = "";
let mapDrag = null;
let sidebarCollapsed = localStorage.getItem("glasssync.sidebarCollapsed") === "true";
let wallSlideIndex = 0;
let wallRotationTimer = null;
let wallRotationSignature = "";
let activeConfigSection = localStorage.getItem("glasssync.configSection") || "hosts";
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));
const DEVICE_ICONS = [
  { id: "router", label: "Roteador", symbol: "&#128246;" },
  { id: "switch", label: "Switch", symbol: "&#8644;" },
  { id: "firewall", label: "Firewall", symbol: "&#128737;" },
  { id: "server", label: "Servidor", symbol: "&#128421;" },
  { id: "access-point", label: "Access point", symbol: "&#128246;" },
  { id: "onu", label: "ONU", symbol: "&#128225;" },
  { id: "camera", label: "Camera", symbol: "&#128247;" },
  { id: "cloud", label: "Nuvem", symbol: "&#9729;" },
  { id: "generic", label: "Generico", symbol: "&#9670;" },
];

const viewCopy = {
  dashboard: ["Visao operacional", "Estado em tempo real da infraestrutura monitorada."],
  problems: ["Problemas", "Incidentes abertos, impacto e reconhecimento do operador."],
  devices: ["Hosts", "Inventario, disponibilidade e controles de monitoramento."],
  services: ["Servicos", "Visao de impacto dos servicos que sustentam a operacao."],
  maps: ["Mapas", "Topologia editavel com estado visual dos hosts e ligacoes."],
  wall: ["Mural NOC", "Visualizacao de operacao para monitores e salas de acompanhamento."],
  dashboards: ["Paineis", "Painel configuravel para salas, operacao e acompanhamento executivo."],
  analysis: ["Analise", "Disponibilidade, incidentes e indicadores acumulados."],
  events: ["Eventos", "Historico de mudancas e acoes da operacao."],
  config: ["Configuracao", "Hosts, manutencao, destinos e integracao Telegram."],
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Nao foi possivel concluir a operacao.");
  return data;
}

async function loadState({ quiet = false } = {}) {
  if (isLoading) return;
  isLoading = true;
  try {
    state = await api("/api/state");
    render();
    $("#lastUpdate").textContent = `Atualizado ${new Intl.DateTimeFormat("pt-BR", { timeStyle: "medium" }).format(new Date())}`;
  } catch (error) {
    if (!quiet) showNotice(error.message, "error");
  } finally {
    isLoading = false;
  }
}

function render() {
  syncSidebarButton();
  document.title = `${state.settings.siteName || "GlassSync NOC"} | Monitoramento`;
  $("#siteName").textContent = state.settings.siteName || "GlassSync NOC";
  $("#siteNameInput").value = state.settings.siteName || "GlassSync NOC";
  renderSummary();
  renderServerHealth();
  renderGroupHealth();
  renderCharts();
  renderMaps();
  renderWall();
  renderWallSettings();
  syncConfigTabs();
  renderIconPicker();
  renderDestinationChecks();
  renderDestinations();
  renderServices();
  renderServiceConfig();
  renderPolicies();
  renderDashboards();
  renderAnalysis();
  renderProblems();
  renderDevices();
  renderEvents();
  $("#tokenStatus").textContent = state.settings.hasTelegramToken
    ? "Token configurado. Preencha novamente apenas para trocar."
    : "Nenhum token configurado.";
  $("#providerName").value = state.settings.providerName || "";
  syncWallRotation();
}

function renderSummary() {
  const metrics = state.metrics || {};
  const values = {
    onlineCount: metrics.online || 0,
    offlineCount: metrics.offline || 0,
    problemCount: metrics.openProblems || 0,
    deviceCount: metrics.total || state.devices.length,
    availabilityCount: `${metrics.availability || 0}%`,
    onlinePill: metrics.online || 0,
    offlinePill: metrics.offline || 0,
    problemPill: metrics.openProblems || 0,
    maintenancePill: metrics.maintenance || 0,
  };
  Object.entries(values).forEach(([id, value]) => { $("#" + id).textContent = value; });
}

function renderServerHealth() {
  const server = state.server || {};
  $("#serverHostname").textContent = server.hostname || "Coletor local";
  const memoryTotal = formatBytes(server.memoryTotalBytes || 0);
  const publicNetwork = server.publicNetwork || {};
  const ipv4 = publicNetwork.ipv4 || "nao identificado";
  const ipv6 = publicNetwork.ipv6 || (publicNetwork.ip?.includes(":") ? publicNetwork.ip : "nao identificado");
  const publicProvider = server.providerName || "Nao informado";
  const connectivity = (server.connectivity || []).map((item) => `<div class="connectivityItem ${item.online ? "online" : "offline"}"><span class="stateDot ${item.online ? "online" : "offline"}"></span><strong>${escapeHtml(item.name)}</strong><small>${item.online ? `${item.latencyMs ?? "-"} ms` : "sem resposta"}</small></div>`).join("") || `<p class="hint">Executando testes de internet...</p>`;
  $("#serverHealth").innerHTML = `
    <div class="serverStat"><span>CPU</span><strong>${server.cpuPercent ?? 0}%</strong><small>${server.cpuCores || 0} nucleos</small></div>
    <div class="serverStat"><span>Memoria</span><strong>${server.memoryPercent ?? 0}%</strong><small>${formatBytes(server.memoryUsedBytes || 0)} de ${memoryTotal}</small></div>
    <div class="serverStat"><span>Uptime</span><strong>${formatUptime(server.uptimeSeconds)}</strong><small>${escapeHtml(server.platform || "servidor")}</small></div>
    <div class="serverStat publicNetworkStat"><span>IP publico</span><strong><b>IPv4</b>${escapeHtml(ipv4)}</strong><strong><b>IPv6</b>${escapeHtml(ipv6)}</strong><small>${escapeHtml(publicProvider)}${publicNetwork.city ? ` | ${escapeHtml(publicNetwork.city)}` : ""}</small></div>
    <div class="serverConnectivity"><span>Internet</span><div>${connectivity}</div></div>`;
}

function renderGroupHealth() {
  $("#groupHealth").innerHTML = state.groups.length ? state.groups.map((group) => `
    <article class="groupRow ${group.offline ? "hasIssue" : ""}">
      <div><strong>${escapeHtml(group.name)}</strong><span>${group.total} hosts</span></div>
      <div class="groupCounters"><span class="okText">${group.online} ok</span><span class="dangerText">${group.offline} falha</span>${group.maintenance ? `<span class="mutedText">${group.maintenance} manut.</span>` : ""}</div>
      <strong>${group.availability}%</strong>
    </article>
  `).join("") : empty("Nenhum grupo monitorado.");

  $("#hostWall").innerHTML = state.devices.length ? state.devices
    .sort((a, b) => hostRank(a) - hostRank(b) || a.name.localeCompare(b.name))
    .map(hostTile).join("") : empty("Cadastre o primeiro host em Configuracao.");
}

function hostTile(device) {
  const stateClass = device.inMaintenance ? "maintenance" : device.enabled ? device.status : "paused";
  return `
    <button class="hostTile ${stateClass}" type="button" onclick="openHost('${device.id}')" title="Abrir configuracao de ${escapeHtml(device.name)}">
      <span class="hostSignal"></span>
      <span class="hostIdentity"><strong>${escapeHtml(device.name)}</strong><small>${escapeHtml(device.group || "Sem grupo")}</small></span>
      <span class="hostValue">${device.inMaintenance ? "MANUT." : device.enabled ? device.latencyLabel || statusLabel(device.status) : "PAUSADO"}</span>
      <span class="historyStrip" aria-label="Historico de verificacoes">${historyStrip(device)}</span>
    </button>
  `;
}

function deviceIconMarkup(icon, className = "") {
  const definition = DEVICE_ICONS.find((item) => item.id === icon) || DEVICE_ICONS.find((item) => item.id === "server");
  return `<span class="deviceGlyph ${className}" title="${definition.label}" aria-label="${definition.label}">${definition.symbol}</span>`;
}

function renderIconPicker(selectedIcon) {
  const current = selectedIcon || $("[name='deviceIcon']:checked")?.value || "server";
  $("#iconPicker").innerHTML = DEVICE_ICONS.map((icon) => `
    <label class="iconOption" title="${icon.label}"><input type="radio" name="deviceIcon" value="${icon.id}" ${icon.id === current ? "checked" : ""}>${deviceIconMarkup(icon.id)}<span>${icon.label}</span></label>
  `).join("");
}

function selectedDeviceIcon() {
  return $("[name='deviceIcon']:checked")?.value || "server";
}

function historyStrip(device) {
  const history = (device.history || []).slice(0, 24).reverse();
  return history.length
    ? history.map((item) => `<i class="${item.status}" title="${formatDate(item.checkedAt)}"></i>`).join("")
    : `<i class="unknown"></i>`;
}

function renderCharts() {
  const select = $("#chartDevice");
  if (!state.devices.length) {
    select.innerHTML = "";
    $("#deviceChart").innerHTML = empty("Cadastre um host para iniciar a coleta de graficos.");
    return;
  }

  const currentId = select.value;
  const selectedId = state.devices.some((device) => device.id === currentId) ? currentId : state.devices[0].id;
  select.innerHTML = state.devices.map((device) => `<option value="${device.id}" ${device.id === selectedId ? "selected" : ""}>${escapeHtml(device.name)} (${escapeHtml(device.ip)})</option>`).join("");
  renderDeviceChart(state.devices.find((device) => device.id === selectedId));
}

function renderDeviceChart(device) {
  const samples = (device.history || []).slice(0, 120).reverse();
  if (!samples.length) {
    $("#deviceChart").innerHTML = empty("Aguardando as primeiras verificacoes deste host.");
    return;
  }

  const width = 960;
  const height = 260;
  const padding = { top: 22, right: 22, bottom: 38, left: 50 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const values = samples.filter((sample) => sample.status === "online" && Number.isFinite(sample.latencyMs)).map((sample) => sample.latencyMs);
  const maxLatency = Math.max(10, Math.ceil((Math.max(...values, 0) * 1.2) / 10) * 10);
  const xAt = (index) => padding.left + (samples.length === 1 ? plotWidth / 2 : (index / (samples.length - 1)) * plotWidth);
  const yAt = (value) => padding.top + plotHeight - (value / maxLatency) * plotHeight;
  const grid = [0, .25, .5, .75, 1].map((ratio) => {
    const y = padding.top + plotHeight * ratio;
    const label = `${Math.round(maxLatency * (1 - ratio))} ms`;
    return `<line x1="${padding.left}" y1="${y}" x2="${width - padding.right}" y2="${y}" class="chartGrid"/><text x="${padding.left - 8}" y="${y + 4}" class="chartAxis" text-anchor="end">${label}</text>`;
  }).join("");
  const bands = samples.map((sample, index) => {
    const barWidth = Math.max(2, plotWidth / samples.length);
    const x = Math.max(padding.left, xAt(index) - barWidth / 2);
    const className = sample.status === "online" ? "up" : sample.status === "offline" ? "down" : "unknown";
    return `<rect x="${x}" y="${padding.top}" width="${barWidth}" height="${plotHeight}" class="statusBand ${className}"><title>${formatDate(sample.checkedAt)}: ${sample.status === "online" ? `${sample.latencyMs ?? "sem latencia"} ms` : "sem resposta"}</title></rect>`;
  }).join("");
  let path = "";
  let hasPreviousPoint = false;
  samples.forEach((sample, index) => {
    if (sample.status === "online" && Number.isFinite(sample.latencyMs)) {
      path += `${hasPreviousPoint ? "L" : "M"}${xAt(index).toFixed(1)},${yAt(sample.latencyMs).toFixed(1)} `;
      hasPreviousPoint = true;
    } else {
      hasPreviousPoint = false;
    }
  });
  const dots = samples.map((sample, index) => sample.status === "online" && Number.isFinite(sample.latencyMs)
    ? `<circle cx="${xAt(index)}" cy="${yAt(sample.latencyMs)}" r="2.6" class="chartPoint"><title>${formatDate(sample.checkedAt)}: ${sample.latencyMs} ms</title></circle>` : "").join("");
  const onlineSamples = samples.filter((sample) => sample.status === "online").length;
  const availability = Math.round((onlineSamples / samples.length) * 100);
  const averageLatency = values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;

  $("#deviceChart").innerHTML = `
    <div class="chartStats"><span><b>${availability}%</b> disponibilidade nas amostras</span><span><b>${averageLatency === null ? "--" : `${averageLatency} ms`}</b> latencia media</span><span><b>${samples.length}</b> verificacoes exibidas</span></div>
    <div class="chartWrap"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Grafico de latencia e disponibilidade de ${escapeHtml(device.name)}">${grid}${bands}${path ? `<path d="${path}" class="latencyLine"/>${dots}` : ""}<line x1="${padding.left}" y1="${height - padding.bottom}" x2="${width - padding.right}" y2="${height - padding.bottom}" class="chartAxisLine"/><text x="${padding.left}" y="${height - 13}" class="chartAxis">${formatShortTime(samples[0].checkedAt)}</text><text x="${width - padding.right}" y="${height - 13}" class="chartAxis" text-anchor="end">${formatShortTime(samples[samples.length - 1].checkedAt)}</text></svg></div>
    <p class="chartLegend"><span><i class="legendLine"></i>Latencia de resposta</span><span><i class="legendBand up"></i>Online</span><span><i class="legendBand down"></i>Sem resposta</span></p>
  `;
}

function renderMaps() {
  const mapSelect = $("#mapSelect");
  if (!state.maps.length) {
    activeMapId = "";
    mapSelect.innerHTML = `<option value="">Nenhum mapa</option>`;
    $("#mapHostSelect").innerHTML = "";
    $("#topologyCanvas").style.width = "100%";
    $("#topologyCanvas").style.height = "620px";
    $("#topologyLinks").setAttribute("viewBox", "0 0 1200 620");
    $("#topologyLinks").innerHTML = "";
    $("#topologyNodes").innerHTML = empty("Crie um mapa para iniciar a topologia.");
    $("#mapHostCount").textContent = "";
    $("#mapLatencyCharts").innerHTML = empty("Adicione hosts para acompanhar a latencia.");
    return;
  }

  if (!state.maps.some((map) => map.id === activeMapId)) activeMapId = state.maps[0].id;
  const map = activeMap();
  mapSelect.innerHTML = state.maps.map((item) => `<option value="${item.id}" ${item.id === map.id ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("");
  const mappedDeviceIds = new Set(map.nodes.map((node) => node.deviceId));
  const availableHosts = state.devices.filter((device) => !mappedDeviceIds.has(device.id));
  $("#mapHostSelect").innerHTML = availableHosts.length
    ? availableHosts.map((device) => `<option value="${device.id}">${escapeHtml(device.name)} (${escapeHtml(device.ip)})</option>`).join("")
    : `<option value="">Todos os hosts ja estao no mapa</option>`;
  $("#addMapHost").disabled = !availableHosts.length;
  $("#connectMapNodes").disabled = selectedMapNodeIds.length !== 2;
  $("#removeMapSelection").disabled = !selectedMapLinkId && selectedMapNodeIds.length !== 1;
  drawTopology(map);
}

const WALL_SLIDES = { map: "Topologia", services: "Servicos", links: "Links e coletor" };

function wallSettings() {
  return state.settings.nocWall || { mapId: "", autoRotate: true, rotationSeconds: 45, slides: ["map", "services", "links"] };
}

function selectedWallMap(wall = wallSettings()) {
  return state.maps.find((map) => map.id === wall.mapId) || state.maps.slice().sort((a, b) => b.nodes.length - a.nodes.length || a.name.localeCompare(b.name))[0];
}

function renderWallSettings() {
  const wall = wallSettings();
  const selectedMapId = selectedWallMap(wall)?.id || "";
  $("#nocWallMap").innerHTML = `<option value="">Primeiro mapa disponivel</option>${state.maps.map((map) => `<option value="${map.id}" ${map.id === selectedMapId ? "selected" : ""}>${escapeHtml(map.name)}</option>`).join("")}`;
  $("#nocWallRotation").value = wall.rotationSeconds || 45;
  $("#nocWallAutoRotate").checked = wall.autoRotate !== false;
  const slides = new Set(wall.slides || []);
  $("#nocWallSlideChecks").innerHTML = Object.entries(WALL_SLIDES).map(([id, label]) => `<label><input type="checkbox" name="nocWallSlide" value="${id}" ${slides.has(id) ? "checked" : ""}>${label}</label>`).join("");
  const targets = state.settings.internetTargets || [];
  $("#internetTarget1Name").value = targets[0]?.name || ""; $("#internetTarget1Host").value = targets[0]?.host || "";
  $("#internetTarget2Name").value = targets[1]?.name || ""; $("#internetTarget2Host").value = targets[1]?.host || "";
}

function renderWall() {
  const wall = wallSettings();
  const slides = wall.slides?.length ? wall.slides : ["map"];
  if (wallSlideIndex >= slides.length) wallSlideIndex = 0;
  const slide = slides[wallSlideIndex];
  $("#wallTitle").textContent = WALL_SLIDES[slide] || "Operacao NOC";
  $("#nocWallContent").innerHTML = slide === "map" ? wallMapSlide(wall) : slide === "services" ? wallServicesSlide() : wallLinksSlide();
  $("#wallSlideDots").innerHTML = slides.map((item, index) => `<button type="button" class="${index === wallSlideIndex ? "active" : ""}" title="${WALL_SLIDES[item]}" onclick="showWallSlide(${index})"></button>`).join("");
  $("#wallLastUpdate").textContent = `Dados ${new Intl.DateTimeFormat("pt-BR", { timeStyle: "medium" }).format(new Date())}`;
  updateWallClock();
}

function wallMapSlide(wall) {
  const map = selectedWallMap(wall);
  if (!map) return `<section class="wallEmpty">Crie e configure um mapa para exibir a topologia no mural.</section>`;
  const devices = [...new Map(map.nodes.map((node) => {
    const device = state.devices.find((item) => item.id === node.deviceId);
    return device ? [device.id, device] : null;
  }).filter(Boolean)).values()];
  return `<div class="wallMapLayout"><section class="wallMapStage"><div class="wallMapTitle"><span>${escapeHtml(map.name)}</span><small>${map.nodes.length} hosts | ${map.links.length} ligacoes</small></div><svg class="wallMap" viewBox="0 0 ${map.width} ${map.height}" role="img" aria-label="Topologia ${escapeHtml(map.name)}">${map.links.map(wallTopologyLink).join("")}${map.nodes.map(wallTopologyNode).join("")}</svg></section><aside class="wallIncidentPanel"><div class="wallAlerts"><p class="eyebrow">Atencao imediata</p><h3>${state.metrics.openProblems || 0} incidentes abertos</h3><div class="wallProblemList">${state.problems.filter((item) => item.status === "open").slice(0, 4).map((problem) => `<div class="wallProblem severity-${problem.severity}"><span>${severityLabel(problem.severity)}</span><strong>${escapeHtml(problem.deviceName)}</strong><small>${durationFrom(problem.startedAt)}</small></div>`).join("") || `<p class="wallOk">Nenhum incidente ativo</p>`}</div></div><div class="wallMapTelemetry"><div class="wallTelemetryHead"><div><p class="eyebrow">Telemetria</p><h3>Latencia dos hosts</h3></div><span>${devices.length} hosts</span></div><div class="wallTelemetryCharts">${devices.map(mapLatencyCard).join("") || `<p class="wallEmpty">Sem hosts no mapa.</p>`}</div></div><div class="wallMapLegend"><span><i class="online"></i>Operacional</span><span><i class="offline"></i>Falha</span><span><i class="unknown"></i>Aguardando</span></div></aside></div>`;
}

function wallTopologyLink(link) {
  const map = state.maps.find((item) => item.nodes.some((node) => node.id === link.fromNodeId)) || state.maps.find((item) => item.links.some((item) => item.id === link.id));
  const from = map?.nodes.find((node) => node.id === link.fromNodeId);
  const to = map?.nodes.find((node) => node.id === link.toNodeId);
  if (!from || !to) return "";
  const status = topologyLinkStatus(from, to);
  const x1 = from.x + 90; const y1 = from.y + 36; const x2 = to.x + 90; const y2 = to.y + 36;
  const path = `M${x1},${y1} L${x2},${y2}`;
  return `<path d="${path}" class="wallMapLink ${status}"/><circle class="wallMapProbe ${status}" r="5"><animateMotion dur="2.4s" repeatCount="indefinite" path="${path}"/></circle>`;
}

function wallTopologyNode(node) {
  const device = state.devices.find((item) => item.id === node.deviceId);
  if (!device) return "";
  const status = topologyStatus(device);
  const name = escapeHtml(device.name).slice(0, 26);
  return `<g class="wallMapNode ${status}" transform="translate(${node.x},${node.y})"><rect width="190" height="74" rx="3"/><rect class="wallMapNodeSignal" width="6" height="74"/><text class="wallMapNodeName" x="17" y="27">${name}</text><text class="wallMapNodeIp" x="17" y="45">${escapeHtml(device.ip)}</text><text class="wallMapNodeStatus" x="17" y="63">${escapeHtml(status === "online" ? device.latencyLabel || "online" : status === "offline" ? "sem resposta" : "aguardando")}</text></g>`;
}

function wallServicesSlide() {
  const services = state.services.length ? state.services : [];
  return `<div class="wallServiceLayout"><section class="wallServices"><div class="wallSectionHead"><div><p class="eyebrow">Impacto de negocio</p><h3>Servicos monitorados</h3></div><span>${services.filter((service) => service.status === "online").length}/${services.length} operacionais</span></div><div class="wallServiceGrid">${services.map((service) => `<article class="wallService ${service.status}"><span class="status ${service.status}">${serviceStatusLabel(service)}</span><h3>${escapeHtml(service.name)}</h3><p>${escapeHtml(service.description || "Servico monitorado")}</p><div><strong>${service.availability}%</strong><small>disponibilidade</small><strong>${service.impactedHostIds.length}</strong><small>impactados</small></div></article>`).join("") || `<p class="wallEmpty">Cadastre servicos para apresentar o impacto no mural.</p>`}</div></section><section class="wallHosts"><div class="wallSectionHead"><div><p class="eyebrow">Infraestrutura</p><h3>Hosts em atencao</h3></div><span>${state.metrics.online || 0} online</span></div><div>${state.devices.slice().sort((a, b) => hostRank(a) - hostRank(b)).slice(0, 12).map((device) => `<div class="wallHost ${topologyStatus(device)}"><i></i><strong>${escapeHtml(device.name)}</strong><span>${escapeHtml(device.group || "Sem grupo")}</span><b>${escapeHtml(device.latencyLabel || statusLabel(device.status))}</b></div>`).join("") || `<p class="wallEmpty">Sem hosts cadastrados.</p>`}</div></section></div>`;
}

function wallLinksSlide() {
  const server = state.server || {};
  const network = server.publicNetwork || {};
  const targets = server.connectivity || [];
  return `<div class="wallLinkLayout"><section class="wallCollector"><p class="eyebrow">Coletor e saida de internet</p><h3>${escapeHtml(server.hostname || "Coletor local")}</h3><div class="wallCollectorStats"><div><span>CPU</span><strong>${server.cpuPercent ?? 0}%</strong></div><div><span>RAM</span><strong>${server.memoryPercent ?? 0}%</strong></div><div><span>Uptime</span><strong>${formatUptime(server.uptimeSeconds)}</strong></div></div><div class="wallPublicIp"><span>IPv4</span><strong>${escapeHtml(network.ipv4 || "nao identificado")}</strong><span>IPv6</span><strong>${escapeHtml(network.ipv6 || "nao identificado")}</strong><small>${escapeHtml(server.providerName || "Nao informado")}</small></div></section><section class="wallLinks"><div class="wallSectionHead"><div><p class="eyebrow">Qualidade dos links</p><h3>Testes de internet</h3></div><span>${targets.filter((target) => target.online).length}/${targets.length} respondendo</span></div><div class="wallLinkGrid">${targets.map(wallLinkCard).join("") || `<p class="wallEmpty">Configure os alvos de internet.</p>`}</div></section></div>`;
}

function wallLinkCard(target) {
  const samples = (target.history || []).slice(0, 60).reverse();
  const values = samples.filter((sample) => sample.online && Number.isFinite(sample.latencyMs)).map((sample) => sample.latencyMs);
  const width = 420; const height = 130; const max = Math.max(10, Math.ceil((Math.max(...values, 0) * 1.25) / 10) * 10);
  const xAt = (index) => 10 + (samples.length < 2 ? 200 : (index / (samples.length - 1)) * 400);
  const yAt = (value) => 10 + 92 - (value / max) * 92;
  let path = ""; let previous = false;
  samples.forEach((sample, index) => { if (sample.online && Number.isFinite(sample.latencyMs)) { path += `${previous ? "L" : "M"}${xAt(index).toFixed(1)},${yAt(sample.latencyMs).toFixed(1)} `; previous = true; } else previous = false; });
  const availability = samples.length ? Math.round((samples.filter((sample) => sample.online).length / samples.length) * 100) : 0;
  const average = values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
  return `<article class="wallLinkCard ${target.online ? "online" : "offline"}"><div><span class="status ${target.online ? "online" : "offline"}">${target.online ? "online" : "falha"}</span><h3>${escapeHtml(target.name)}</h3><small>${escapeHtml(target.host)}</small></div><strong>${target.online ? `${target.latencyMs ?? "-"} ms` : "sem resposta"}</strong><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Historico de latencia ${escapeHtml(target.name)}"><line x1="10" y1="42" x2="410" y2="42" class="wallLinkGridLine"/><line x1="10" y1="72" x2="410" y2="72" class="wallLinkGridLine"/><line x1="10" y1="102" x2="410" y2="102" class="wallLinkGridLine"/>${path ? `<path d="${path}" class="wallLinkLine"/>` : ""}</svg><footer><span>${availability}% disp.</span><span>${average === null ? "sem amostras" : `${average} ms media`}</span><span>${samples.length} testes</span></footer></article>`;
}

function showWallSlide(index) { const slides = wallSettings().slides || ["map"]; wallSlideIndex = (index + slides.length) % slides.length; renderWall(); }
function updateWallClock() { const now = new Date(); const clock = $("#wallClock"); if (clock) clock.textContent = new Intl.DateTimeFormat("pt-BR", { timeStyle: "medium" }).format(now); const status = $("#wallStatus"); if (status) status.textContent = `${state.metrics.openProblems || 0} incidentes | ${state.metrics.online || 0} hosts online`; }
function syncWallRotation() { const wall = wallSettings(); const signature = JSON.stringify([wall.autoRotate, wall.rotationSeconds, wall.slides]); if (signature === wallRotationSignature) return; wallRotationSignature = signature; window.clearInterval(wallRotationTimer); wallRotationTimer = null; if (wall.autoRotate && wall.slides.length > 1) wallRotationTimer = window.setInterval(() => { const panel = $("[data-view-panel='wall']"); if (panel?.classList.contains("active")) showWallSlide(wallSlideIndex + 1); }, wall.rotationSeconds * 1000); }

function activeMap() {
  return state.maps.find((map) => map.id === activeMapId);
}

function drawTopology(map) {
  const canvas = $("#topologyCanvas");
  canvas.style.width = `${map.width}px`;
  canvas.style.height = `${map.height}px`;
  const links = $("#topologyLinks");
  links.setAttribute("viewBox", `0 0 ${map.width} ${map.height}`);
  links.setAttribute("width", map.width);
  links.setAttribute("height", map.height);
  links.innerHTML = map.links.map((link) => topologyLinkMarkup(map, link)).join("");
  $("#topologyNodes").innerHTML = map.nodes.map((node) => topologyNodeMarkup(map, node)).join("") || empty("Adicione hosts a este mapa.");
  $$("[data-map-node]").forEach((nodeButton) => {
    nodeButton.addEventListener("pointerdown", (event) => beginMapDrag(event, nodeButton.dataset.mapNode));
    nodeButton.addEventListener("click", () => {
      if (!mapDrag?.moved) selectMapNode(nodeButton.dataset.mapNode);
    });
  });
  $$("[data-map-link]").forEach((line) => line.addEventListener("click", () => selectMapLink(line.dataset.mapLink)));
  renderMapTelemetry(map);
}

function renderMapTelemetry(map) {
  const devices = [...new Map(map.nodes.map((node) => {
    const device = state.devices.find((item) => item.id === node.deviceId);
    return device ? [device.id, device] : null;
  }).filter(Boolean)).values()];
  $("#mapHostCount").textContent = `${devices.length} hosts`;
  $("#mapLatencyCharts").innerHTML = devices.length
    ? devices.map(mapLatencyCard).join("")
    : empty("Adicione hosts para acompanhar a latencia.");
}

function mapLatencyCard(device) {
  const samples = (device.history || []).slice(0, 48).reverse();
  const values = samples.filter((sample) => sample.status === "online" && Number.isFinite(sample.latencyMs)).map((sample) => sample.latencyMs);
  const width = 290;
  const height = 88;
  const padding = { top: 10, right: 8, bottom: 9, left: 8 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const maxLatency = Math.max(10, Math.ceil((Math.max(...values, 0) * 1.2) / 10) * 10);
  const xAt = (index) => padding.left + (samples.length < 2 ? plotWidth / 2 : (index / (samples.length - 1)) * plotWidth);
  const yAt = (value) => padding.top + plotHeight - (value / maxLatency) * plotHeight;
  let path = "";
  let hasPreviousPoint = false;
  samples.forEach((sample, index) => {
    if (sample.status === "online" && Number.isFinite(sample.latencyMs)) {
      path += `${hasPreviousPoint ? "L" : "M"}${xAt(index).toFixed(1)},${yAt(sample.latencyMs).toFixed(1)} `;
      hasPreviousPoint = true;
    } else hasPreviousPoint = false;
  });
  const status = topologyStatus(device);
  const current = status === "online" ? device.latencyLabel || "online" : status === "offline" ? "sem resposta" : status === "maintenance" ? "manutencao" : "aguardando";
  const availability = samples.length ? Math.round((samples.filter((sample) => sample.status === "online").length / samples.length) * 100) : 0;
  const offlineBands = samples.map((sample, index) => sample.status === "offline"
    ? `<rect x="${xAt(index) - Math.max(2, plotWidth / Math.max(samples.length, 1) / 2)}" y="${padding.top}" width="${Math.max(2, plotWidth / Math.max(samples.length, 1))}" height="${plotHeight}" class="miniOutage"/>` : "").join("");
  return `<article class="mapLatencyCard ${status}"><div class="mapLatencyTitle">${deviceIconMarkup(device.icon)}<div><strong>${escapeHtml(device.name)}</strong><span>${escapeHtml(device.ip)}</span></div><b>${escapeHtml(current)}</b></div><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Latencia de ${escapeHtml(device.name)}">${offlineBands}<line x1="${padding.left}" y1="${padding.top + plotHeight * .33}" x2="${width - padding.right}" y2="${padding.top + plotHeight * .33}" class="miniGrid"/><line x1="${padding.left}" y1="${padding.top + plotHeight * .66}" x2="${width - padding.right}" y2="${padding.top + plotHeight * .66}" class="miniGrid"/>${path ? `<path d="${path}" class="miniLatencyLine"/>` : `<line x1="${padding.left}" y1="${padding.top + plotHeight / 2}" x2="${width - padding.right}" y2="${padding.top + plotHeight / 2}" class="miniNoData"/>`}</svg><div class="mapLatencyMeta"><span>${availability}% disp.</span><span>${values.length ? `${Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)} ms medio` : "sem amostras"}</span></div></article>`;
}

function topologyNodeMarkup(map, node) {
  const device = state.devices.find((item) => item.id === node.deviceId);
  if (!device) return "";
  const status = topologyStatus(device);
  const selected = selectedMapNodeIds.includes(node.id) ? "selected" : "";
  return `<button class="topologyNode ${status} ${selected}" data-map-node="${node.id}" type="button" style="left:${node.x}px;top:${node.y}px" title="${escapeHtml(device.name)}"><span class="topologyNodeSignal"></span>${deviceIconMarkup(device.icon, "topologyDeviceIcon")}<span class="topologyNodeInfo"><strong>${escapeHtml(device.name)}</strong><small>${escapeHtml(device.ip)}</small></span><em>${status === "online" ? device.latencyLabel || "online" : status === "offline" ? "falha" : status === "maintenance" ? "manutencao" : "aguardando"}</em></button>`;
}

function topologyLinkMarkup(map, link) {
  const from = map.nodes.find((node) => node.id === link.fromNodeId);
  const to = map.nodes.find((node) => node.id === link.toNodeId);
  if (!from || !to) return "";
  const status = topologyLinkStatus(from, to);
  const selected = selectedMapLinkId === link.id ? "selected" : "";
  const x1 = from.x + 90;
  const y1 = from.y + 36;
  const x2 = to.x + 90;
  const y2 = to.y + 36;
  return `<line class="topologyLinkHit" data-map-link="${link.id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><line class="topologyLink ${status} ${selected}" data-topology-link="${link.id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
}

function topologyStatus(device) {
  if (!device) return "unknown";
  if (device.inMaintenance) return "maintenance";
  if (!device.enabled || device.status === "unknown") return "unknown";
  return device.status === "online" ? "online" : "offline";
}

function topologyLinkStatus(fromNode, toNode) {
  const fromDevice = state.devices.find((device) => device.id === fromNode.deviceId);
  const toDevice = state.devices.find((device) => device.id === toNode.deviceId);
  const statuses = [topologyStatus(fromDevice), topologyStatus(toDevice)];
  if (statuses.includes("offline")) return "offline";
  if (statuses.includes("maintenance") || statuses.includes("unknown")) return "maintenance";
  return "online";
}

function selectMapNode(id) {
  selectedMapLinkId = "";
  if (selectedMapNodeIds.includes(id)) selectedMapNodeIds = selectedMapNodeIds.filter((nodeId) => nodeId !== id);
  else selectedMapNodeIds = selectedMapNodeIds.length >= 2 ? [id] : [...selectedMapNodeIds, id];
  renderMaps();
}

function selectMapLink(id) {
  selectedMapNodeIds = [];
  selectedMapLinkId = id;
  renderMaps();
}

function beginMapDrag(event, nodeId) {
  if (event.button !== 0) return;
  const map = activeMap();
  const node = map?.nodes.find((item) => item.id === nodeId);
  if (!map || !node) return;
  event.preventDefault();
  mapDrag = { map, node, startX: event.clientX, startY: event.clientY, startLeft: node.x, startTop: node.y, moved: false };
  window.addEventListener("pointermove", moveMapDrag);
  window.addEventListener("pointerup", endMapDrag, { once: true });
}

function moveMapDrag(event) {
  if (!mapDrag) return;
  const { map, node } = mapDrag;
  const nextX = Math.min(map.width - 190, Math.max(0, Math.round(mapDrag.startLeft + event.clientX - mapDrag.startX)));
  const nextY = Math.min(map.height - 90, Math.max(0, Math.round(mapDrag.startTop + event.clientY - mapDrag.startY)));
  if (nextX === node.x && nextY === node.y) return;
  mapDrag.moved = true;
  node.x = nextX;
  node.y = nextY;
  updateTopologyGeometry(map);
}

async function endMapDrag() {
  window.removeEventListener("pointermove", moveMapDrag);
  const drag = mapDrag;
  if (!drag) return;
  if (drag.moved) {
    try {
      await api(`/api/maps/${drag.map.id}/nodes/${drag.node.id}`, { method: "PUT", body: JSON.stringify({ x: drag.node.x, y: drag.node.y }) });
    } catch (error) {
      showNotice(error.message, "error");
      await loadState();
    }
  }
  window.setTimeout(() => { mapDrag = null; }, 0);
}

function updateTopologyGeometry(map) {
  const node = mapDrag?.node;
  const element = node && document.querySelector(`[data-map-node="${node.id}"]`);
  if (element) { element.style.left = `${node.x}px`; element.style.top = `${node.y}px`; }
  map.links.forEach((link) => {
    const from = map.nodes.find((item) => item.id === link.fromNodeId);
    const to = map.nodes.find((item) => item.id === link.toNodeId);
    const lines = $$("[data-map-link]").filter((item) => item.dataset.mapLink === link.id);
    lines.forEach((line) => {
      line.setAttribute("x1", from.x + 90); line.setAttribute("y1", from.y + 36);
      line.setAttribute("x2", to.x + 90); line.setAttribute("y2", to.y + 36);
    });
  });
}

function playMapProbes(map, mode) {
  const links = $("#topologyLinks");
  links.querySelectorAll(".probePulse").forEach((pulse) => pulse.remove());
  $$('[data-topology-link]').forEach((line) => line.classList.toggle("testing", mode === "testing"));
  if (!map.links.length) return;
  const repeatCount = mode === "testing" ? "indefinite" : "1";
  const duration = mode === "testing" ? "1.15s" : "1.45s";
  const pulses = map.links.map((link, index) => {
    const from = map.nodes.find((node) => node.id === link.fromNodeId);
    const to = map.nodes.find((node) => node.id === link.toNodeId);
    if (!from || !to) return "";
    const status = mode === "testing" ? "testing" : topologyLinkStatus(from, to);
    const path = `M${from.x + 90},${from.y + 36} L${to.x + 90},${to.y + 36}`;
    return `<circle class="probePulse ${status}" r="6"><animateMotion begin="${index * 0.12}s" dur="${duration}" repeatCount="${repeatCount}" path="${path}"/></circle>`;
  }).join("");
  links.insertAdjacentHTML("beforeend", pulses);
}

function stopMapProbes() {
  $("#topologyLinks").querySelectorAll(".probePulse").forEach((pulse) => pulse.remove());
  $$('[data-topology-link]').forEach((line) => line.classList.remove("testing"));
}

function renderProblems() {
  const openProblems = state.problems.filter((problem) => problem.status === "open");
  const severityFilter = $("#problemSeverityFilter").value;
  const ackFilter = $("#problemAckFilter").value;
  const groupFilter = $("#problemGroupFilter").value.trim().toLowerCase();
  const filtered = openProblems.filter((problem) => {
    const severityOk = severityFilter === "all" || problem.severity === severityFilter;
    const acknowledgmentOk = ackFilter === "all" || (ackFilter === "ack" ? problem.acknowledgedAt : !problem.acknowledgedAt);
    const groupOk = !groupFilter || String(problem.group || "").toLowerCase().includes(groupFilter);
    return severityOk && acknowledgmentOk && groupOk;
  });

  $("#dashboardProblems").innerHTML = openProblems.length
    ? openProblems.slice(0, 5).map(problemCard).join("")
    : empty("Nenhum problema ativo. A operacao esta estavel.");

  $("#problemsTable").innerHTML = filtered.length ? `
    <table>
      <thead><tr><th>Severidade</th><th>Problema</th><th>Grupo</th><th>Inicio</th><th>Duracao</th><th>Reconhecimento</th><th></th></tr></thead>
      <tbody>${filtered.map(problemRow).join("")}</tbody>
    </table>
  ` : empty("Nenhum problema ativo para os filtros selecionados.");
}

function problemCard(problem) {
  return `
    <article class="problemItem severity-${problem.severity}">
      <span class="severityBadge">${severityLabel(problem.severity)}</span>
      <div><strong>${escapeHtml(problem.deviceName || "Dispositivo")}</strong><p>${escapeHtml(problem.message)}</p></div>
      <div class="problemMeta"><span>${durationFrom(problem.startedAt)}</span>${problem.acknowledgedAt ? `<small>Reconhecido</small>` : `<button class="linkButton" type="button" onclick="acknowledgeProblem('${problem.id}')">Reconhecer</button>`}</div>
    </article>
  `;
}

function problemRow(problem) {
  return `
    <tr>
      <td><span class="severityBadge severity-${problem.severity}">${severityLabel(problem.severity)}</span></td>
      <td><strong>${escapeHtml(problem.deviceName || "")}</strong><br><span class="meta">${escapeHtml(problem.message)}</span></td>
      <td>${escapeHtml(problem.group || "Sem grupo")}</td><td>${formatDate(problem.startedAt)}</td><td>${durationFrom(problem.startedAt)}</td>
      <td>${problem.acknowledgedAt ? `<span class="acknowledged">${escapeHtml(problem.acknowledgedBy || "Operador")}<br><small>${formatDate(problem.acknowledgedAt)}</small></span>` : `<span class="unacknowledged">Pendente</span>`}</td>
      <td>${problem.acknowledgedAt ? "" : `<button class="ghost compactButton" type="button" onclick="acknowledgeProblem('${problem.id}')">Reconhecer</button>`}</td>
    </tr>
  `;
}

function renderDevices() {
  const search = $("#deviceSearch").value.trim().toLowerCase();
  const statusFilter = $("#deviceStatusFilter").value;
  const devices = state.devices.filter((device) => {
    const textOk = !search || `${device.name} ${device.ip} ${device.group}`.toLowerCase().includes(search);
    const visualStatus = device.inMaintenance ? "maintenance" : !device.enabled ? "paused" : device.status;
    return textOk && (statusFilter === "all" || visualStatus === statusFilter);
  });

  $("#devicesTable").innerHTML = devices.length ? `
    <table>
      <thead><tr><th>Status</th><th>Host</th><th>Grupo</th><th>Disponibilidade</th><th>Ultima resposta</th><th>Ultima checagem</th><th>Acoes</th></tr></thead>
      <tbody>${devices.map(deviceRow).join("")}</tbody>
    </table>
  ` : empty("Nenhum host encontrado.");
}

function deviceRow(device) {
  const visualStatus = device.inMaintenance ? "maintenance" : !device.enabled ? "paused" : device.status;
  return `
    <tr>
      <td><span class="status ${visualStatus}">${visualStatus === "maintenance" ? "manutencao" : statusLabel(visualStatus)}</span></td>
      <td><strong>${escapeHtml(device.name)}</strong><br><span class="meta">${escapeHtml(device.ip)} | ${device.intervalSeconds}s | ${severityLabel(device.severity)}</span></td>
      <td>${escapeHtml(device.group || "Sem grupo")}</td>
      <td><div class="availability"><strong>${deviceAvailability(device)}%</strong><span class="historyStrip">${historyStrip(device)}</span></div></td>
      <td>${escapeHtml(device.latencyLabel || "aguardando")}</td><td>${formatDate(device.lastCheckedAt)}</td>
      <td class="tableActions"><button class="ghost compactButton" type="button" onclick="runCheck('${device.id}')">Testar</button><button class="ghost compactButton" type="button" onclick="editDevice('${device.id}')">Editar</button></td>
    </tr>
  `;
}

function renderEvents() {
  const recent = state.events.slice(0, 8);
  $("#dashboardEvents").innerHTML = recent.length ? recent.map(eventItem).join("") : empty("Nenhum evento registrado.");
  $("#events").innerHTML = state.events.length ? state.events.map(eventItem).join("") : empty("Nenhum evento registrado.");
}

function eventItem(event) {
  return `<div class="event"><span class="${event.type}"><strong>${severityLabel(event.severity || "info")}</strong>${escapeHtml(event.message)}</span><span class="meta">${formatDate(event.createdAt)}</span></div>`;
}

function renderDestinationChecks() {
  const selected = new Set($$("[name='destinationIds']:checked").map((input) => input.value));
  $("#destinationChecks").innerHTML = state.destinations.length ? state.destinations.map((destination) => `
    <label><input type="checkbox" name="destinationIds" value="${destination.id}" ${selected.has(destination.id) ? "checked" : ""}>${escapeHtml(destination.name)}</label>
  `).join("") : `<p class="hint">Cadastre um destino para receber alertas.</p>`;
}

function renderDestinations() {
  $("#destinations").innerHTML = state.destinations.length ? state.destinations.map((destination) => `
    <div class="destinationItem"><div><p>${escapeHtml(destination.name)}</p><p class="meta">${destination.enabled ? "ativo" : "pausado"}</p></div><div class="destinationActions"><button type="button" class="ghost compactButton" onclick="editDestination('${destination.id}')">Editar</button><button type="button" class="ghost compactButton" onclick="removeDestination('${destination.id}')">Remover</button></div></div>
  `).join("") : `<p class="hint">Nenhum destino cadastrado.</p>`;
}

function serviceStatusLabel(service) {
  return service.status === "offline" ? "impactado" : service.status === "unknown" ? "aguardando" : service.status === "paused" ? "pausado" : "operacional";
}

function renderServices() {
  $("#servicesGrid").innerHTML = state.services.length ? state.services.map((service) => `
    <article class="serviceCard ${service.status}">
      <div class="serviceCardHead"><span class="status ${service.status}">${serviceStatusLabel(service)}</span><span class="severityBadge severity-${service.severity}">${severityLabel(service.severity)}</span></div>
      <h3>${escapeHtml(service.name)}</h3><p>${escapeHtml(service.description || "Sem descricao operacional.")}</p>
      <div class="serviceStats"><span><strong>${service.availability}%</strong> disponibilidade</span><span><strong>${service.hostCount}</strong> hosts</span><span><strong>${service.impactedHostIds.length}</strong> impacto</span></div>
      <button class="ghost compactButton" type="button" onclick="editService('${service.id}')">Editar</button>
    </article>`).join("") : empty("Cadastre um servico em Configuracao para acompanhar impacto por negocio.");
}

function renderServiceConfig() {
  const selected = new Set($$("[name='serviceDeviceIds']:checked").map((input) => input.value));
  $("#serviceDeviceChecks").innerHTML = state.devices.length ? state.devices.map((device) => `<label><input type="checkbox" name="serviceDeviceIds" value="${device.id}" ${selected.has(device.id) ? "checked" : ""}>${escapeHtml(device.name)} <small>${escapeHtml(device.ip)}</small></label>`).join("") : `<p class="hint">Cadastre hosts antes de criar um servico.</p>`;
}

function renderPolicies() {
  const select = $("#deviceAlertPolicy");
  const selected = select.value;
  select.innerHTML = `<option value="">Somente abertura e recuperacao</option>${state.alertPolicies.map((policy) => `<option value="${policy.id}" ${policy.id === selected ? "selected" : ""}>${escapeHtml(policy.name)}${policy.enabled ? "" : " (pausada)"}</option>`).join("")}`;
  $("#policyConfigList").innerHTML = state.alertPolicies.length ? state.alertPolicies.map((policy) => `<div class="destinationItem"><div><p>${escapeHtml(policy.name)}</p><p class="meta">${policy.repeatMinutes ? `repete em ${policy.repeatMinutes} min` : "sem repeticao"}${policy.escalateAfterMinutes ? ` | escala em ${policy.escalateAfterMinutes} min` : ""}</p></div><div class="destinationActions"><button type="button" class="ghost compactButton" onclick="editPolicy('${policy.id}')">Editar</button><button type="button" class="ghost compactButton" onclick="removePolicy('${policy.id}')">Remover</button></div></div>`).join("") : `<p class="hint">Sem politicas de repeticao. Alertas continuam na abertura e recuperacao.</p>`;
  $("#serviceConfigList").innerHTML = state.services.length ? state.services.map((service) => `<div class="destinationItem"><div><p>${escapeHtml(service.name)}</p><p class="meta">${service.deviceIds.length} hosts</p></div><div class="destinationActions"><button type="button" class="ghost compactButton" onclick="editService('${service.id}')">Editar</button><button type="button" class="ghost compactButton" onclick="removeService('${service.id}')">Remover</button></div></div>`).join("") : `<p class="hint">Nenhum servico cadastrado.</p>`;
}

const DASHBOARD_WIDGETS = {
  summary: "Resumo operacional", server: "Servidor e internet", problems: "Problemas ativos", hosts: "Estado dos hosts", groups: "Saude por grupo", services: "Servicos", events: "Eventos recentes", maps: "Topologias",
};

function renderDashboards() {
  const select = $("#dashboardSelect");
  const currentId = select.value;
  const selected = state.dashboards.find((item) => item.id === currentId) || state.dashboards[0];
  select.innerHTML = state.dashboards.length ? state.dashboards.map((dashboard) => `<option value="${dashboard.id}" ${dashboard.id === selected?.id ? "selected" : ""}>${escapeHtml(dashboard.name)}</option>`).join("") : `<option value="">Sem painel salvo</option>`;
  const widgets = new Set(selected?.widgets || []);
  $("#dashboardWidgetChecks").innerHTML = Object.entries(DASHBOARD_WIDGETS).map(([id, label]) => `<label><input type="checkbox" name="dashboardWidget" value="${id}" ${widgets.has(id) ? "checked" : ""}>${label}</label>`).join("");
  $("#customDashboard").innerHTML = selected ? selected.widgets.map((widget) => dashboardWidget(widget)).join("") : empty("Crie um painel e escolha os widgets que deseja exibir.");
}

function dashboardWidget(widget) {
  if (widget === "summary") return `<section class="content dashboardWidget"><div><p class="eyebrow">Resumo</p><h2>${state.metrics.online || 0} hosts operacionais</h2></div><div class="widgetNumbers"><span>${state.metrics.offline || 0}<small>falhas</small></span><span>${state.metrics.openProblems || 0}<small>problemas</small></span><span>${state.metrics.availability || 0}%<small>disponibilidade</small></span></div></section>`;
  if (widget === "server") return `<section class="content dashboardWidget"><div><p class="eyebrow">Coletor</p><h2>${escapeHtml(state.server.hostname || "Servidor")}</h2></div><p>CPU ${state.server.cpuPercent ?? 0}% | Memoria ${state.server.memoryPercent ?? 0}% | Uptime ${formatUptime(state.server.uptimeSeconds)}</p><div class="widgetConnection">${(state.server.connectivity || []).map((item) => `<span class="${item.online ? "okText" : "dangerText"}">${escapeHtml(item.name)}: ${item.online ? `${item.latencyMs ?? "-"} ms` : "falha"}</span>`).join(" | ")}</div></section>`;
  if (widget === "problems") return `<section class="content dashboardWidget"><div><p class="eyebrow">Incidentes</p><h2>Problemas ativos</h2></div><div class="problemList">${state.problems.filter((item) => item.status === "open").slice(0, 4).map(problemCard).join("") || empty("Nenhum problema ativo.")}</div></section>`;
  if (widget === "hosts") return `<section class="content dashboardWidget"><div><p class="eyebrow">Hosts</p><h2>Estado atual</h2></div><div class="hostWall compactWall">${state.devices.slice().sort((a, b) => hostRank(a) - hostRank(b)).slice(0, 12).map(hostTile).join("") || empty("Sem hosts.")}</div></section>`;
  if (widget === "groups") return `<section class="content dashboardWidget"><div><p class="eyebrow">Grupos</p><h2>Saude por grupo</h2></div><div class="groupHealth">${state.groups.slice(0, 6).map((group) => `<article class="groupRow ${group.offline ? "hasIssue" : ""}"><div><strong>${escapeHtml(group.name)}</strong><span>${group.total} hosts</span></div><div class="groupCounters"><span class="okText">${group.online} ok</span><span class="dangerText">${group.offline} falha</span></div><strong>${group.availability}%</strong></article>`).join("") || empty("Sem grupos.")}</div></section>`;
  if (widget === "services") return `<section class="content dashboardWidget"><div><p class="eyebrow">Servicos</p><h2>Impacto de negocio</h2></div><div class="miniServiceList">${state.services.map((service) => `<div><span class="status ${service.status}">${serviceStatusLabel(service)}</span><strong>${escapeHtml(service.name)}</strong><span>${service.availability}%</span></div>`).join("") || empty("Sem servicos.")}</div></section>`;
  if (widget === "events") return `<section class="content dashboardWidget"><div><p class="eyebrow">Eventos</p><h2>Ultimas mudancas</h2></div><div class="events compactEvents">${state.events.slice(0, 6).map(eventItem).join("") || empty("Sem eventos.")}</div></section>`;
  return `<section class="content dashboardWidget"><div><p class="eyebrow">Topologia</p><h2>${state.maps.length} mapas configurados</h2></div><p>${state.maps.map((map) => `${escapeHtml(map.name)} (${map.nodes.length} hosts)`).join(" | ") || "Nenhum mapa cadastrado."}</p></section>`;
}

function renderAnalysis() {
  const devices = state.devices.slice().sort((a, b) => deviceAvailability(a) - deviceAvailability(b));
  const totalDowntime = devices.reduce((sum, device) => sum + (device.downtimeSeconds || 0), 0);
  const resolved = state.problems.filter((problem) => problem.status === "resolved").length;
  $("#analysisSummary").innerHTML = `<article class="metric info"><span>Disponibilidade geral</span><strong>${state.metrics.availability || 0}%</strong><small>verificacoes acumuladas</small></article><article class="metric danger"><span>Tempo indisponivel</span><strong>${formatUptime(totalDowntime)}</strong><small>hosts monitorados</small></article><article class="metric warning"><span>Incidentes resolvidos</span><strong>${resolved}</strong><small>historico local</small></article><article class="metric ok"><span>Servicos operacionais</span><strong>${state.services.filter((item) => item.status === "online").length}</strong><small>de ${state.services.length} configurados</small></article>`;
  $("#analysisTable").innerHTML = devices.length ? `<table><thead><tr><th>Host</th><th>Grupo</th><th>Disponibilidade</th><th>Falhas</th><th>Tempo indisponivel</th><th>Tags</th></tr></thead><tbody>${devices.map((device) => `<tr><td><strong>${escapeHtml(device.name)}</strong><br><span class="meta">${escapeHtml(device.ip)}</span></td><td>${escapeHtml(device.group || "Sem grupo")}</td><td>${deviceAvailability(device)}%</td><td>${device.failedChecks || 0}</td><td>${formatUptime(device.downtimeSeconds || 0)}</td><td>${escapeHtml((device.tags || []).join(", ") || "-")}</td></tr>`).join("")}</tbody></table>` : empty("Sem dados para analisar.");
}

function selectedDestinationIds() { return $$("[name='destinationIds']:checked").map((input) => input.value); }

function switchView(view) {
  $$(".navItem").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  $$("[data-view-panel]").forEach((panel) => panel.classList.toggle("active", panel.dataset.viewPanel === view));
  $("#viewTitle").textContent = viewCopy[view][0];
  $("#viewSubtitle").textContent = viewCopy[view][1];
  if (view === "wall") renderWall();
}

function switchConfigSection(section) {
  activeConfigSection = section;
  localStorage.setItem("glasssync.configSection", section);
  syncConfigTabs();
}

function syncConfigTabs() {
  $$(".configTab").forEach((tab) => tab.classList.toggle("active", tab.dataset.configSection === activeConfigSection));
  $$("[data-config-panel]").forEach((panel) => panel.classList.toggle("active", panel.dataset.configPanel === activeConfigSection));
}

$("#deviceForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const id = $("#deviceId").value;
    const payload = {
      name: $("#deviceName").value, ip: $("#deviceIp").value, group: $("#deviceGroup").value,
      intervalSeconds: Number($("#deviceInterval").value), failThreshold: Number($("#failThreshold").value),
      successThreshold: Number($("#successThreshold").value), severity: $("#deviceSeverity").value, icon: selectedDeviceIcon(),
      destinationIds: selectedDestinationIds(), enabled: $("#deviceEnabled").checked,
      maintenanceUntil: toIsoOrEmpty($("#maintenanceUntil").value), maintenanceNote: $("#maintenanceNote").value,
      location: $("#deviceLocation").value, responsible: $("#deviceResponsible").value, vendor: $("#deviceVendor").value,
      model: $("#deviceModel").value, linkProvider: $("#deviceLinkProvider").value, notes: $("#deviceNotes").value,
      tags: $("#deviceTags").value.split(",").map((tag) => tag.trim()).filter(Boolean), alertPolicyId: $("#deviceAlertPolicy").value,
    };
    await api(id ? `/api/devices/${id}` : "/api/devices", { method: id ? "PUT" : "POST", body: JSON.stringify(payload) });
    clearDeviceForm(); showNotice("Host salvo."); await loadState(); switchView("devices");
  } catch (error) { showNotice(error.message, "error"); }
});

$("#destinationForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const id = $("#destinationId").value;
    await api(id ? `/api/destinations/${id}` : "/api/destinations", { method: id ? "PUT" : "POST", body: JSON.stringify({ name: $("#destinationName").value, telegramChatId: $("#telegramChatId").value, enabled: $("#destinationEnabled").checked }) });
    clearDestinationForm(); showNotice("Destino salvo."); await loadState();
  } catch (error) { showNotice(error.message, "error"); }
});

$("#settingsForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const internetTargets = [
      { name: $("#internetTarget1Name").value, host: $("#internetTarget1Host").value, enabled: true },
      { name: $("#internetTarget2Name").value, host: $("#internetTarget2Host").value, enabled: true },
    ].filter((target) => target.name.trim() && target.host.trim());
    const nocWall = { mapId: $("#nocWallMap").value, autoRotate: $("#nocWallAutoRotate").checked, rotationSeconds: Number($("#nocWallRotation").value), slides: $$("[name='nocWallSlide']:checked").map((input) => input.value) };
    await api("/api/settings", { method: "PUT", body: JSON.stringify({ telegramBotToken: $("#telegramBotToken").value, siteName: $("#siteNameInput").value, providerName: $("#providerName").value, internetTargets, nocWall }) });
    $("#telegramBotToken").value = ""; showNotice("Configuracao salva."); await loadState();
  } catch (error) { showNotice(error.message, "error"); }
});

$("#serviceForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const id = $("#serviceId").value;
    const payload = { name: $("#serviceName").value, description: $("#serviceDescription").value, severity: $("#serviceSeverity").value, tags: $("#serviceTags").value.split(",").map((tag) => tag.trim()).filter(Boolean), deviceIds: $$("[name='serviceDeviceIds']:checked").map((input) => input.value), enabled: $("#serviceEnabled").checked };
    await api(id ? `/api/services/${id}` : "/api/services", { method: id ? "PUT" : "POST", body: JSON.stringify(payload) });
    clearServiceForm(); showNotice("Servico salvo."); await loadState(); switchView("services");
  } catch (error) { showNotice(error.message, "error"); }
});

$("#policyForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const id = $("#policyId").value;
    const payload = { name: $("#policyName").value, repeatMinutes: Number($("#policyRepeatMinutes").value), escalateAfterMinutes: Number($("#policyEscalateMinutes").value), enabled: $("#policyEnabled").checked };
    await api(id ? `/api/alert-policies/${id}` : "/api/alert-policies", { method: id ? "PUT" : "POST", body: JSON.stringify(payload) });
    clearPolicyForm(); showNotice("Politica salva."); await loadState();
  } catch (error) { showNotice(error.message, "error"); }
});

$$(".nav").forEach((nav) => nav.addEventListener("click", (event) => {
  const button = event.target.closest("[data-view]");
  if (button) switchView(button.dataset.view);
}));
$(".configTabs").addEventListener("click", (event) => {
  const button = event.target.closest("[data-config-section]");
  if (button) switchConfigSection(button.dataset.configSection);
});
$("#deviceSearch").addEventListener("input", renderDevices);
$("#deviceStatusFilter").addEventListener("change", renderDevices);
$("#problemSeverityFilter").addEventListener("change", renderProblems);
$("#problemAckFilter").addEventListener("change", renderProblems);
$("#problemGroupFilter").addEventListener("input", renderProblems);
$("#clearDevice").addEventListener("click", clearDeviceForm);
$("#clearDestination").addEventListener("click", clearDestinationForm);
$("#clearService").addEventListener("click", clearServiceForm);
$("#clearPolicy").addEventListener("click", clearPolicyForm);
$("#refresh").addEventListener("click", () => loadState());
$("#refreshTop").addEventListener("click", () => loadState());
$("#chartDevice").addEventListener("change", (event) => renderDeviceChart(state.devices.find((device) => device.id === event.target.value)));
$("#mapSelect").addEventListener("change", (event) => { activeMapId = event.target.value; selectedMapNodeIds = []; selectedMapLinkId = ""; renderMaps(); });
$("#createMap").addEventListener("click", createMap);
$("#addMapHost").addEventListener("click", addHostToMap);
$("#connectMapNodes").addEventListener("click", connectMapNodes);
$("#removeMapSelection").addEventListener("click", removeMapSelection);
$("#testMapLinks").addEventListener("click", testMapHosts);
$("#sidebarToggle").addEventListener("click", toggleSidebar);
$("#fullscreen").addEventListener("click", toggleFullscreen);
$("#mapFullscreen").addEventListener("click", toggleMapFullscreen);
$("#wallPrevious").addEventListener("click", () => showWallSlide(wallSlideIndex - 1));
$("#wallNext").addEventListener("click", () => showWallSlide(wallSlideIndex + 1));
$("#wallFullscreen").addEventListener("click", toggleWallFullscreen);
$("#newService").addEventListener("click", () => { switchView("config"); switchConfigSection("services"); clearServiceForm(); });
$("#createDashboard").addEventListener("click", createDashboard);
$("#saveDashboard").addEventListener("click", saveDashboard);
$("#deleteDashboard").addEventListener("click", deleteDashboard);
$("#dashboardSelect").addEventListener("change", renderDashboards);
$("#exportReport").addEventListener("click", exportReport);
document.addEventListener("fullscreenchange", syncFullscreenButton);
document.addEventListener("keydown", (event) => {
  const target = event.target;
  if (event.key.toLowerCase() === "f" && !event.ctrlKey && !event.metaKey && !event.altKey && !["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) {
    event.preventDefault();
    toggleFullscreen();
  }
});

function editDevice(id) {
  const device = state.devices.find((item) => item.id === id); if (!device) return;
  switchView("config");
  switchConfigSection("hosts");
  $("#deviceId").value = device.id; $("#deviceName").value = device.name; $("#deviceIp").value = device.ip; $("#deviceGroup").value = device.group || "";
  $("#deviceInterval").value = device.intervalSeconds; $("#failThreshold").value = device.failThreshold || 1; $("#successThreshold").value = Math.max(2, Number(device.successThreshold || 2));
  $("#deviceSeverity").value = device.severity || "high"; $("#deviceEnabled").checked = device.enabled; $("#maintenanceUntil").value = toLocalInput(device.maintenanceUntil); $("#maintenanceNote").value = device.maintenanceNote || ""; renderIconPicker(device.icon || "server");
  $("#deviceLocation").value = device.location || ""; $("#deviceResponsible").value = device.responsible || ""; $("#deviceVendor").value = device.vendor || ""; $("#deviceModel").value = device.model || ""; $("#deviceLinkProvider").value = device.linkProvider || ""; $("#deviceTags").value = (device.tags || []).join(", "); $("#deviceNotes").value = device.notes || "";
  renderDestinationChecks(); $$("[name='destinationIds']").forEach((input) => { input.checked = (device.destinationIds || []).includes(input.value); });
  renderPolicies(); $("#deviceAlertPolicy").value = device.alertPolicyId || "";
  $("#deviceSubmit").textContent = "Salvar host";
}

function openHost(id) { editDevice(id); }

async function runCheck(id) {
  try { showNotice("Teste em andamento..."); await api(`/api/devices/${id}/check`, { method: "POST" }); await loadState(); showNotice("Teste concluido."); } catch (error) { showNotice(error.message, "error"); }
}

async function acknowledgeProblem(id) {
  try { await api(`/api/problems/${id}/acknowledge`, { method: "POST", body: JSON.stringify({ by: "Operador NOC" }) }); await loadState(); showNotice("Problema reconhecido."); } catch (error) { showNotice(error.message, "error"); }
}

async function removeDevice(id) {
  if (!window.confirm("Remover este host e encerrar seus problemas ativos?")) return;
  try { await api(`/api/devices/${id}`, { method: "DELETE" }); showNotice("Host removido."); await loadState(); } catch (error) { showNotice(error.message, "error"); }
}

function editDestination(id) {
  const destination = state.destinations.find((item) => item.id === id); if (!destination) return;
  switchView("config"); switchConfigSection("alerts"); $("#destinationId").value = destination.id; $("#destinationName").value = destination.name; $("#telegramChatId").value = destination.telegramChatId; $("#destinationEnabled").checked = destination.enabled; $("#destinationSubmit").textContent = "Salvar destino";
}

async function removeDestination(id) {
  if (!window.confirm("Remover este destino de alerta?")) return;
  try { await api(`/api/destinations/${id}`, { method: "DELETE" }); showNotice("Destino removido."); await loadState(); } catch (error) { showNotice(error.message, "error"); }
}

function editService(id) {
  const service = state.services.find((item) => item.id === id); if (!service) return;
  switchView("config");
  switchConfigSection("services");
  $("#serviceId").value = service.id; $("#serviceName").value = service.name; $("#serviceDescription").value = service.description || ""; $("#serviceSeverity").value = service.severity || "high"; $("#serviceTags").value = (service.tags || []).join(", "); $("#serviceEnabled").checked = service.enabled;
  renderServiceConfig(); $$("[name='serviceDeviceIds']").forEach((input) => { input.checked = service.deviceIds.includes(input.value); });
  $("#serviceSubmit").textContent = "Salvar servico";
}

async function removeService(id) {
  if (!window.confirm("Remover este servico?")) return;
  try { await api(`/api/services/${id}`, { method: "DELETE" }); showNotice("Servico removido."); await loadState(); } catch (error) { showNotice(error.message, "error"); }
}

function clearServiceForm() { $("#serviceId").value = ""; $("#serviceName").value = ""; $("#serviceDescription").value = ""; $("#serviceSeverity").value = "high"; $("#serviceTags").value = ""; $("#serviceEnabled").checked = true; $("#serviceSubmit").textContent = "Adicionar servico"; renderServiceConfig(); }

function editPolicy(id) {
  const policy = state.alertPolicies.find((item) => item.id === id); if (!policy) return;
  switchView("config"); switchConfigSection("alerts"); $("#policyId").value = policy.id; $("#policyName").value = policy.name; $("#policyRepeatMinutes").value = policy.repeatMinutes; $("#policyEscalateMinutes").value = policy.escalateAfterMinutes; $("#policyEnabled").checked = policy.enabled; $("#policySubmit").textContent = "Salvar politica";
}

async function removePolicy(id) {
  if (!window.confirm("Remover esta politica?")) return;
  try { await api(`/api/alert-policies/${id}`, { method: "DELETE" }); showNotice("Politica removida."); await loadState(); } catch (error) { showNotice(error.message, "error"); }
}

function clearPolicyForm() { $("#policyId").value = ""; $("#policyName").value = ""; $("#policyRepeatMinutes").value = "0"; $("#policyEscalateMinutes").value = "0"; $("#policyEnabled").checked = true; $("#policySubmit").textContent = "Adicionar politica"; }

async function createDashboard() {
  try {
    const name = $("#dashboardName").value.trim() || "Novo painel NOC";
    await api("/api/dashboards", { method: "POST", body: JSON.stringify({ name, widgets: ["summary", "server", "problems", "hosts"] }) });
    $("#dashboardName").value = ""; await loadState(); showNotice("Painel criado.");
  } catch (error) { showNotice(error.message, "error"); }
}

async function saveDashboard() {
  const id = $("#dashboardSelect").value;
  if (!id) return showNotice("Crie um painel antes de salvar widgets.", "error");
  const current = state.dashboards.find((item) => item.id === id);
  try { await api(`/api/dashboards/${id}`, { method: "PUT", body: JSON.stringify({ name: current.name, widgets: $$("[name='dashboardWidget']:checked").map((input) => input.value) }) }); await loadState(); showNotice("Painel atualizado."); } catch (error) { showNotice(error.message, "error"); }
}

async function deleteDashboard() {
  const id = $("#dashboardSelect").value;
  if (!id || !window.confirm("Excluir este painel?")) return;
  try { await api(`/api/dashboards/${id}`, { method: "DELETE" }); await loadState(); showNotice("Painel removido."); } catch (error) { showNotice(error.message, "error"); }
}

function exportReport() {
  const rows = [["Host", "IP", "Grupo", "Disponibilidade", "Falhas", "Tempo indisponivel", "Tags"], ...state.devices.map((device) => [device.name, device.ip, device.group || "", `${deviceAvailability(device)}%`, device.failedChecks || 0, formatUptime(device.downtimeSeconds || 0), (device.tags || []).join("; ")])];
  const csv = rows.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\n");
  const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })); link.download = `glasssync-relatorio-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); URL.revokeObjectURL(link.href);
}

async function createMap() {
  try {
    const name = $("#mapName").value.trim() || "Nova topologia";
    const map = await api("/api/maps", { method: "POST", body: JSON.stringify({ name }) });
    activeMapId = map.id;
    selectedMapNodeIds = [];
    selectedMapLinkId = "";
    $("#mapName").value = "";
    await loadState();
    showNotice("Mapa criado.");
  } catch (error) { showNotice(error.message, "error"); }
}

async function addHostToMap() {
  const map = activeMap();
  const deviceId = $("#mapHostSelect").value;
  if (!map || !deviceId) return;
  try {
    await api(`/api/maps/${map.id}/nodes`, { method: "POST", body: JSON.stringify({ deviceId }) });
    await loadState();
  } catch (error) { showNotice(error.message, "error"); }
}

async function connectMapNodes() {
  const map = activeMap();
  if (!map || selectedMapNodeIds.length !== 2) return;
  try {
    await api(`/api/maps/${map.id}/links`, { method: "POST", body: JSON.stringify({ fromNodeId: selectedMapNodeIds[0], toNodeId: selectedMapNodeIds[1] }) });
    selectedMapNodeIds = [];
    await loadState();
  } catch (error) { showNotice(error.message, "error"); }
}

async function removeMapSelection() {
  const map = activeMap();
  if (!map) return;
  const isLink = Boolean(selectedMapLinkId);
  const selectedId = isLink ? selectedMapLinkId : selectedMapNodeIds[0];
  if (!selectedId || !window.confirm(`Remover ${isLink ? "esta ligacao" : "este host"} da topologia?`)) return;
  try {
    const type = isLink ? "links" : "nodes";
    await api(`/api/maps/${map.id}/${type}/${selectedId}`, { method: "DELETE" });
    selectedMapNodeIds = [];
    selectedMapLinkId = "";
    await loadState();
  } catch (error) { showNotice(error.message, "error"); }
}

async function testMapHosts() {
  const map = activeMap();
  if (!map) return;
  const deviceIds = [...new Set(map.nodes.map((node) => node.deviceId))].filter((id) => state.devices.find((device) => device.id === id)?.enabled);
  try {
    playMapProbes(map, "testing");
    showNotice("Executando teste de ping na topologia...");
    await Promise.all(deviceIds.map((id) => api(`/api/devices/${id}/check`, { method: "POST" })));
    await loadState();
    playMapProbes(activeMap(), "result");
    window.setTimeout(() => { stopMapProbes(); renderMaps(); }, 1650);
    showNotice("Teste de ping concluido.");
  } catch (error) { stopMapProbes(); showNotice(error.message, "error"); }
}

function clearDeviceForm() {
  $("#deviceId").value = ""; $("#deviceName").value = ""; $("#deviceIp").value = ""; $("#deviceGroup").value = ""; $("#deviceInterval").value = "30"; $("#failThreshold").value = "1"; $("#successThreshold").value = "2"; $("#deviceSeverity").value = "high"; $("#deviceEnabled").checked = true; $("#maintenanceUntil").value = ""; $("#maintenanceNote").value = ""; $("#deviceLocation").value = ""; $("#deviceResponsible").value = ""; $("#deviceVendor").value = ""; $("#deviceModel").value = ""; $("#deviceLinkProvider").value = ""; $("#deviceTags").value = ""; $("#deviceNotes").value = ""; $("#deviceSubmit").textContent = "Adicionar host"; renderIconPicker("server"); renderDestinationChecks(); renderPolicies(); $("#deviceAlertPolicy").value = "";
}

function clearDestinationForm() { $("#destinationId").value = ""; $("#destinationName").value = ""; $("#telegramChatId").value = ""; $("#destinationEnabled").checked = true; $("#destinationSubmit").textContent = "Adicionar destino"; }

function showNotice(message, type = "success") { const notice = $("#notice"); notice.textContent = message; notice.className = `notice ${type}`; notice.hidden = false; window.clearTimeout(showNotice.timer); showNotice.timer = window.setTimeout(() => { notice.hidden = true; }, 3500); }
async function toggleFullscreen() { try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); } catch { showNotice("O navegador bloqueou o modo de tela cheia.", "error"); } }
async function toggleMapFullscreen() { try { const workspace = $("#topologyWorkspace"); if (document.fullscreenElement === workspace) await document.exitFullscreen(); else await workspace.requestFullscreen(); } catch { showNotice("O navegador bloqueou o modo de tela cheia.", "error"); } }
async function toggleWallFullscreen() { try { const wall = $("#nocWall"); if (document.fullscreenElement === wall) await document.exitFullscreen(); else await wall.requestFullscreen(); } catch { showNotice("O navegador bloqueou o modo de tela cheia.", "error"); } }
function toggleSidebar() { sidebarCollapsed = !sidebarCollapsed; localStorage.setItem("glasssync.sidebarCollapsed", String(sidebarCollapsed)); syncSidebarButton(); }
function syncSidebarButton() { document.body.classList.toggle("sidebarCollapsed", sidebarCollapsed); $("#sidebarToggle").textContent = sidebarCollapsed ? "Abrir menu" : "Ocultar menu"; }
function syncFullscreenButton() { const fullscreenElement = document.fullscreenElement; document.body.classList.toggle("fullscreenActive", Boolean(fullscreenElement)); $("#fullscreen").textContent = fullscreenElement ? "Sair da tela cheia" : "Tela cheia"; $("#mapFullscreen").textContent = fullscreenElement === $("#topologyWorkspace") ? "Sair da tela cheia" : "Tela cheia"; $("#wallFullscreen").textContent = fullscreenElement === $("#nocWall") ? "Sair da tela cheia" : "Tela cheia"; }
function empty(message) { return `<p class="empty">${message}</p>`; }
function deviceAvailability(device) { return device.totalChecks ? Math.round(((device.successfulChecks || 0) / device.totalChecks) * 100) : 0; }
function hostRank(device) { return device.inMaintenance ? 2 : !device.enabled ? 3 : device.status === "offline" ? 0 : device.status === "unknown" ? 1 : 4; }
function durationFrom(value) { if (!value) return "0s"; const seconds = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 1000)); if (seconds < 60) return `${seconds}s`; const minutes = Math.floor(seconds / 60); if (minutes < 60) return `${minutes}min`; const hours = Math.floor(minutes / 60); if (hours < 24) return `${hours}h ${minutes % 60}min`; const days = Math.floor(hours / 24); return `${days}d ${hours % 24}h`; }
function formatUptime(value) { const seconds = Math.max(0, Math.round(Number(value) || 0)); if (seconds < 60) return `${seconds}s`; const minutes = Math.floor(seconds / 60); if (minutes < 60) return `${minutes}min`; const hours = Math.floor(minutes / 60); if (hours < 24) return `${hours}h ${minutes % 60}min`; const days = Math.floor(hours / 24); return `${days}d ${hours % 24}h`; }
function formatBytes(value) { const bytes = Number(value) || 0; if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`; return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`; }
function formatDate(value) { if (!value) return "Nunca"; return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium" }).format(new Date(value)); }
function formatShortTime(value) { if (!value) return ""; return new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(new Date(value)); }
function toIsoOrEmpty(value) { return value ? new Date(value).toISOString() : null; }
function toLocalInput(value) { if (!value) return ""; const date = new Date(value); const tzOffset = date.getTimezoneOffset() * 60000; return new Date(date.getTime() - tzOffset).toISOString().slice(0, 16); }
function statusLabel(status) { return { online: "online", offline: "offline", unknown: "aguardando", paused: "pausado" }[status] || status; }
function severityLabel(severity) { return { info: "Info", warning: "Aviso", average: "Media", high: "Alta", disaster: "Desastre" }[severity] || "Alta"; }
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char])); }

Object.assign(window, { editDevice, openHost, runCheck, acknowledgeProblem, removeDevice, editDestination, removeDestination, editService, removeService, editPolicy, removePolicy, showWallSlide });
loadState();
setInterval(() => loadState({ quiet: true }), 5000);
setInterval(updateWallClock, 1000);
