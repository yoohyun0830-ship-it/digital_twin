// ================================================================
// 화곡동 배달 시뮬레이터 v5
// ================================================================
"use strict";

// ── 유틸 ──────────────────────────────────────────────────────
function randUniform(min, max) { return Math.random() * (max - min) + min; }
function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function randNormal(mean, std) {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return mean + std * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function clamp(val, lo, hi) { return Math.max(lo, Math.min(hi, val)); }
function sigmoid(x) { return 1 / (1 + Math.exp(-x)); }

const REF_LAT = 37.5427;
function kmToLat(km) { return km / 111; }
function kmToLng(km) { return km / (111 * Math.cos(REF_LAT * Math.PI / 180)); }
function randNearCenter(center, radiusKm) {
  const r = radiusKm * Math.sqrt(Math.random());
  const th = Math.random() * 2 * Math.PI;
  return [center[0] + kmToLat(r * Math.cos(th)), center[1] + kmToLng(r * Math.sin(th))];
}
function formatTime(sec) {
  const base = 11 * 3600;
  const total = base + Math.floor(sec);
  const h = Math.floor(total / 3600) % 24;
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
function fmtMin(sec) { return (sec / 60).toFixed(1); }
function fmtMinI(sec) { return Math.round(sec / 60); }
function fmtHHMM(sec) { const base = 11 * 3600; const total = base + Math.floor(sec); const h = Math.floor(total / 3600) % 24; const m = Math.floor((total % 3600) / 60); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; }

// ── 전역 상태 ──────────────────────────────────────────────────
let simSec = 0;
let simSpeed = 10;
let simRunning = false;
let mainInterval = null;
let orderIdCounter = 1;
let riderIdCounter = 1;
let nextOrderSec = 8;
let prevPeakState = false;
let riderAdjTimer = 0;
let refOrderRatio = 0.60;
let currentWeather = "clear"; // clear | cloudy | rain | windy
let simDayKey = null;        // 현재 선택된 날짜 키 (예: "2026-03-05")
let simFinished = false;

const SIM_TOTAL_SEC = 11 * 3600; // 11:00~22:00 = 11시간

const activeOrders = [];
const completedOrders = [];
const cancelledOrders = [];
const allLogs = [];
let riders = [];

// KPI 누적
let completedCount = 0, totalLeadSec = 0, totalStoreWaitSec = 0;
let totalCustomerDelaySec = 0, delayedCount = 0;
let totalFoodWaitSec = 0, totalRiderWaitSec = 0, totalReward = 0;
let refCompletedCount = 0, refTotalLeadSec = 0;
let refTotalStoreWaitSec = 0, refTotalCustomerDelaySec = 0, refDelayedCount = 0;
let refTotalFoodWaitSec = 0, refTotalRiderWaitSec = 0, refTotalReward = 0;

// ── 설정 ───────────────────────────────────────────────────────
const TICK_MS = 200;
const TICK_SIM_BASE = 0.2;
const DISPATCH_RADIUS_M = 1800;
const MULTISTOP_PROB = 0.52;
const SAME_AREA_BUNDLE_PROB = 0.35;
const DISPATCH_RETRY_BASE_SEC = 40;
const DISPATCH_RETRY_STEP_SEC = 18;
const RIDER_NORMAL = [7, 11];
const RIDER_PEAK = [11, 18];
const ORDER_GEN = {
  // 과도한 주문 폭주를 줄여 보상 신호가 무작위로 무너지는 문제 완화
  lunch: { minSec: 25, maxSec: 55, burstProb: 0.15 },
  dinner: { minSec: 22, maxSec: 50, burstProb: 0.22 },
  normal: { minSec: 80, maxSec: 160, burstProb: 0.04 }
};
// 날씨별 약속 시간(promiseTime): 정상 20분, 악천후(비) 60분
const PROMISE_TIME_NORMAL_SEC = 30 * 60;
const PROMISE_TIME_BAD_SEC = 60 * 60;
function getPromiseTimeSec() {
  return (currentWeather === "rain") ? PROMISE_TIME_BAD_SEC : PROMISE_TIME_NORMAL_SEC;
}
const ALPHA = 0.00023, BETA = 0.00032, DELTA = 1.25;

// 최대 속도: 80 km/h (현실적 제한)
const MAX_SPEED_KPH = 80;
const MIN_SPEED_KPH = 0; // 정차 가능하도록 0으로 수정

// 날씨별 속도 계수
const WEATHER_SPEED_FACTORS = {
  clear: 1.00,
  cloudy: 0.90,
  windy: 0.88,
  rain: 0.75
};

// 날씨 표시 (이모지 + 한글)
const WEATHER_LABELS = {
  clear: "☀ 맑음",
  cloudy: "☁ 흐림",
  rain: "🌧 비",
  windy: "💨 바람"
};

// 날씨 확률 분포 (맑음 45%, 흐림 30%, 비 15%, 바람 10%)
const WEATHER_PROB = [
  { type: "clear", cumul: 0.45 },
  { type: "cloudy", cumul: 0.75 },
  { type: "rain", cumul: 0.90 },
  { type: "windy", cumul: 1.00 }
];

// 시간대별 교통 혼잡 속도 계수
function timeCongestionFactor() {
  const h = simHour();
  if (h >= 12 && h < 13.5) return 0.82;   // 점심 피크 혼잡
  if (h >= 18 && h < 20) return 0.80;     // 저녁 피크 혼잡
  if (h >= 11.5 && h < 12) return 0.88;   // 점심 전 혼잡 증가
  if (h >= 17 && h < 18) return 0.85;     // 저녁 전 혼잡 증가
  if (h >= 13.5 && h < 15) return 0.92;   // 오후 약간 혼잡
  if (h >= 20 && h < 21) return 0.90;     // 저녁 후 잔여 혼잡
  return 1.0;                              // 비피크 시간대
}

// 날짜 문자열로부터 하루 고정 날씨 결정
function determineWeatherForDate(dateKey) {
  // 날짜 기반 해시 → 결정적 랜덤
  let hash = 0;
  for (let i = 0; i < dateKey.length; i++) {
    hash = ((hash << 5) - hash) + dateKey.charCodeAt(i);
    hash |= 0;
  }
  const r = Math.abs(hash % 10000) / 10000;
  for (const wp of WEATHER_PROB) {
    if (r < wp.cumul) return wp.type;
  }
  return "clear";
}

function simSecToMs(durationSec) { return Math.max(50, (durationSec * 1000) / simSpeed); }
function simHour() { return 11 + simSec / 3600; }
function isLunchPeak() { const h = simHour(); return h >= 11.5 && h < 13.5; }
function isDinnerPeak() { const h = simHour(); return h >= 17.5 && h < 20.5; }
function isPeak() { return isLunchPeak() || isDinnerPeak(); }
function timePeriodLabel() {
  const h = Math.floor(simHour());
  if (h < 12) return "오전";
  if (h < 14) return "점심 피크 🔥";
  if (h < 18) return "오후";
  if (h < 21) return "저녁 피크 🔥";
  return "야간";
}
function currentOrderMode() {
  if (isLunchPeak()) return ORDER_GEN.lunch;
  if (isDinnerPeak()) return ORDER_GEN.dinner;
  return ORDER_GEN.normal;
}
function currentCongestionLevel() {
  const pending = activeOrders.filter(o => ["pending", "assigned", "waiting_reassign"].includes(o.status)).length;
  const ratio = pending / Math.max(1, riders.length);
  if (ratio >= 2.5) return "severe";
  if (ratio >= 1.5) return "high";
  return "normal";
}

// ── 지도 ───────────────────────────────────────────────────────
const HWAGOK_CENTER = [37.5427, 126.8413];
const map = L.map("map", { zoomControl: true, minZoom: 13, maxZoom: 18 }).setView(HWAGOK_CENTER, 15);
const mapStatus = document.getElementById("mapStatus");
if (window.hwagokRoads) {
  map.attributionControl.addAttribution('© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> · <a href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL</a>');
  const roadRenderer = L.canvas();
  const roadStyles = {
    local: { color: "#435570", weight: 1.6 },
    connector: { color: "#7393b7", weight: 2.5 },
    arterial: { color: "#dbac68", weight: 3.5 },
    water: { color: "#397eae", weight: 2 }
  };
  for (const [kind, lines] of Object.entries(window.hwagokRoads)) {
    L.polyline(lines, { ...roadStyles[kind], renderer: roadRenderer, interactive: false }).addTo(map);
  }
  mapStatus.hidden = true;
} else {
  mapStatus.textContent = "도로 지도 파일을 찾을 수 없습니다. vendor 폴더를 확인하세요.";
}

const mapResizeObserver = new ResizeObserver(() => map.invalidateSize({ pan: false }));
mapResizeObserver.observe(map.getContainer());

const dynStyle = document.createElement("style");
dynStyle.textContent = `
  .map-ref-store-icon { font-size:28px;line-height:1;filter:drop-shadow(0 0 10px rgba(245,158,11,0.8));cursor:pointer;animation:ref-store-pulse 2s ease-in-out infinite; }
  @keyframes ref-store-pulse { 0%,100%{transform:scale(1)}50%{transform:scale(1.12)} }
  .map-other-store-icon { width:0;height:0;border-left:9px solid transparent;border-right:9px solid transparent;border-bottom:16px solid #f59e0b;filter:drop-shadow(0 2px 3px rgba(0,0,0,.5));cursor:pointer; }
  .map-rider-icon { font-size:22px;line-height:1;filter:drop-shadow(0 2px 3px rgba(0,0,0,.5));cursor:pointer;transition:filter .3s; }
  .map-rider-icon.busy { filter:drop-shadow(0 0 7px #f59e0b) drop-shadow(0 2px 3px rgba(0,0,0,.5)); }
`;
document.head.appendChild(dynStyle);

// ── 매장 ───────────────────────────────────────────────────────
const REFERENCE_STORE = {
  id: -1, name: "화곡동 중식집 (기준매장)", isReference: true,
  latlng: [37.5427, 126.8413], storeType: "중식집"
};
const refIcon = L.divIcon({ html: `<div class="map-ref-store-icon" title="${REFERENCE_STORE.name}">🏠</div>`, className: "", iconSize: [36, 36], iconAnchor: [18, 18] });
REFERENCE_STORE.marker = L.marker(REFERENCE_STORE.latlng, { icon: refIcon, zIndexOffset: 900 })
  .addTo(map).bindPopup(`<b>${REFERENCE_STORE.name}</b><br><span style="color:#f59e0b">★ 기준 매장</span>`);

const CLUSTERS = [
  { name: "화곡역 상권", center: [37.5440, 126.8490], radius: 0.0034, minStores: 9, maxStores: 14 },
  { name: "까치산 상권", center: [37.5370, 126.8320], radius: 0.0032, minStores: 7, maxStores: 12 },
  { name: "강서구청 상권", center: [37.5500, 126.8560], radius: 0.0028, minStores: 6, maxStores: 10 }
];
CLUSTERS.forEach(cl => {
  L.circle(cl.center, { radius: 360, color: "#f59e0b", fillColor: "#f59e0b", fillOpacity: 0.05, weight: 1, dashArray: "6 4" }).addTo(map);
});

const OTHER_STORE_TYPES = [
  { name: "한식집", kitchenFactor: 1.0 },
  { name: "치킨집", kitchenFactor: 1.18 },
  { name: "카페", kitchenFactor: 0.55 },
  { name: "분식집", kitchenFactor: 0.85 },
  { name: "피자집", kitchenFactor: 1.12 },
  { name: "일식집", kitchenFactor: 0.95 }
];
const otherRestaurants = [];
CLUSTERS.forEach((cluster, ci) => {
  const count = randInt(cluster.minStores, cluster.maxStores);
  for (let i = 0; i < count; i++) {
    const latlng = [
      cluster.center[0] + randUniform(-cluster.radius, cluster.radius),
      cluster.center[1] + randUniform(-cluster.radius, cluster.radius)
    ];
    const storeType = OTHER_STORE_TYPES[randInt(0, OTHER_STORE_TYPES.length - 1)];
    const rest = { id: otherRestaurants.length, name: `${cluster.name} ${storeType.name}${i + 1}`, isReference: false, clusterIdx: ci, latlng, storeType: storeType.name, kitchenFactor: storeType.kitchenFactor };
    const icon = L.divIcon({ html: `<div class="map-other-store-icon" title="${rest.name}"></div>`, className: "", iconSize: [20, 18], iconAnchor: [10, 18] });
    rest.marker = L.marker(latlng, { icon }).addTo(map).bindPopup(`<b>${rest.name}</b><br><span style="color:#9094b8">${cluster.name}</span>`);
    otherRestaurants.push(rest);
  }
});
const allRestaurants = [REFERENCE_STORE, ...otherRestaurants];

// ── 속도 영향 구간 ─────────────────────────────────────────────
// type: "crosswalk" | "school" | "traffic_zone" | "hill"
const SPEED_ZONES = [
  // 교통 혼잡 구간
  { name: "화곡역 혼잡", center: [37.5440, 126.8490], radiusM: 550, type: "traffic_zone", speedFactor: 0.55, trafficFactor: 1.22 },
  { name: "까치산 사거리", center: [37.5370, 126.8320], radiusM: 450, type: "traffic_zone", speedFactor: 0.58, trafficFactor: 1.18 },
  { name: "강서구청 제한", center: [37.5500, 126.8560], radiusM: 420, type: "traffic_zone", speedFactor: 0.52, trafficFactor: 1.20 },
  // 횡단보도 (속도 0 수렴, 정차)
  { name: "화곡로 횡단보도", center: [37.5430, 126.8420], radiusM: 80, type: "crosswalk", speedFactor: 0.0, stopSec: 8 },
  { name: "강서로 횡단보도", center: [37.5460, 126.8470], radiusM: 80, type: "crosswalk", speedFactor: 0.0, stopSec: 7 },
  { name: "까치산로 횡단보도", center: [37.5380, 126.8310], radiusM: 80, type: "crosswalk", speedFactor: 0.0, stopSec: 9 },
  // 어린이 보호구역 (속도 0 수렴)
  { name: "화곡초 어린이보호구역", center: [37.5415, 126.8400], radiusM: 150, type: "school", speedFactor: 0.05, stopSec: 12 },
  { name: "강서초 어린이보호구역", center: [37.5490, 126.8540], radiusM: 150, type: "school", speedFactor: 0.05, stopSec: 12 },
  // 언덕길 (속도 감소)
  { name: "개화산 언덕", center: [37.5350, 126.8380], radiusM: 320, type: "hill", speedFactor: 0.65 },
  { name: "강서구 고갯길", center: [37.5520, 126.8500], radiusM: 280, type: "hill", speedFactor: 0.70 }
];

// 지도에 속도 구간 표시
SPEED_ZONES.forEach(z => {
  let color = "#ef4444", fillOpacity = 0.035;
  if (z.type === "crosswalk") { color = "#f97316"; fillOpacity = 0.08; }
  else if (z.type === "school") { color = "#eab308"; fillOpacity = 0.10; }
  else if (z.type === "hill") { color = "#8b5cf6"; fillOpacity = 0.06; }
  L.circle(z.center, { radius: z.radiusM, color, fillColor: color, fillOpacity, weight: 1.5, dashArray: "4 5" }).addTo(map);
});

// ── 경로/거리 ──────────────────────────────────────────────────
const routeCache = new Map();
function distMeters(a, b) { return map.distance(a, b); }
function decodePolyline(encoded) {
  const pts = []; let idx = 0, lat = 0, lng = 0;
  while (idx < encoded.length) {
    let b2, shift = 0, result = 0;
    do { b2 = encoded.charCodeAt(idx++) - 63; result |= (b2 & 0x1f) << shift; shift += 5; } while (b2 >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);
    shift = 0; result = 0;
    do { b2 = encoded.charCodeAt(idx++) - 63; result |= (b2 & 0x1f) << shift; shift += 5; } while (b2 >= 0x20);
    lng += (result & 1) ? ~(result >> 1) : (result >> 1);
    pts.push([lat / 1e5, lng / 1e5]);
  }
  return pts;
}
function linearPath(a, b, steps = 30) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return pts;
}
async function fetchRoute(from, to) {
  const key = `${from[0].toFixed(5)},${from[1].toFixed(5)}|${to[0].toFixed(5)},${to[1].toFixed(5)}`;
  if (routeCache.has(key)) return routeCache.get(key);
  const url = `https://router.project-osrm.org/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=polyline`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    const data = await res.json();
    if (data.code === "Ok" && data.routes.length > 0) {
      const result = { path: decodePolyline(data.routes[0].geometry), distM: data.routes[0].distance, durSec: data.routes[0].duration };
      routeCache.set(key, result);
      return result;
    }
  } catch (_) { }
  const distM = distMeters(from, to);
  return { path: linearPath(from, to, 30), distM, durSec: distM / (28 / 3.6) };
}
function resamplePath(path, steps = 50) {
  if (path.length <= 1) return path;
  const dists = [0];
  for (let i = 1; i < path.length; i++) dists.push(dists[i - 1] + distMeters(path[i - 1], path[i]));
  const total = dists[dists.length - 1];
  if (total === 0) return path;
  const stepD = total / steps;
  const out = [path[0]]; let target = stepD, si = 0;
  while (out.length < steps && si < path.length - 1) {
    if (dists[si + 1] >= target) {
      const t = (target - dists[si]) / (dists[si + 1] - dists[si]);
      out.push([path[si][0] + (path[si + 1][0] - path[si][0]) * t, path[si][1] + (path[si + 1][1] - path[si][1]) * t]);
      target += stepD;
    } else si++;
  }
  out.push(path[path.length - 1]);
  return out;
}
function animateMarker(marker, path, durationMs, onDone, onStep) {
  const intervalMs = Math.max(16, durationMs / path.length);
  let i = 0, cancelled = false;
  const tid = setInterval(() => {
    if (cancelled || i >= path.length) { clearInterval(tid); if (!cancelled && onDone) onDone(); return; }
    const p = path[i++];
    marker.setLatLng(p);
    if (onStep) onStep(p);
  }, intervalMs);
  return { cancel() { cancelled = true; clearInterval(tid); } };
}

// ── 속도 계산 ──────────────────────────────────────────────────
// 구간별 speedFactor 취합 → 최종 속도 반환
function getZoneSpeedFactor(latlng) {
  let speedFactor = 1.0;
  let extraStopSec = 0;
  let inCrosswalk = false, inSchool = false;
  for (const z of SPEED_ZONES) {
    if (distMeters(latlng, z.center) <= z.radiusM) {
      speedFactor = Math.min(speedFactor, z.speedFactor);
      if (z.type === "crosswalk") { inCrosswalk = true; extraStopSec = Math.max(extraStopSec, z.stopSec || 8); }
      if (z.type === "school") { inSchool = true; extraStopSec = Math.max(extraStopSec, z.stopSec || 12); }
    }
  }
  return { speedFactor, extraStopSec, inCrosswalk, inSchool };
}
function weatherSpeedFactor() {
  return WEATHER_SPEED_FACTORS[currentWeather] || 1.0;
}
// 라이더 현재 위치 기준 실제 속도(km/h)
function calcRiderSpeedKph(riderLatlng, baseKph) {
  let s = baseKph; // 기본 최대 80 km/h
  // 시간대 혼잡도 반영 (피크 시간 감속 포함)
  s *= timeCongestionFactor();
  // 날씨 영향
  s *= weatherSpeedFactor();
  // 주변 교통상황 (혼잡도 레벨)
  const congestion = currentCongestionLevel();
  if (congestion === "high") s *= 0.90;
  else if (congestion === "severe") s *= 0.80;
  // 속도제한 구간 / 횡단보도 / 어린이보호구역 / 언덕길
  const zf = getZoneSpeedFactor(riderLatlng);
  s *= zf.speedFactor;
  if (s < 1) s = 0; // 정차
  return clamp(s, MIN_SPEED_KPH, MAX_SPEED_KPH);
}
// 이동 소요시간(초) 계산: 거리 + 신호대기 + 구간 추가 정차
function calcTravelSec(latlng, distM, baseKph) {
  let s = baseKph;
  s *= timeCongestionFactor();
  s *= weatherSpeedFactor();
  const congestion = currentCongestionLevel();
  if (congestion === "high") s *= 0.90;
  else if (congestion === "severe") s *= 0.80;

  // 출발지 기반 추가 감속 (전체 경로 평균을 위해 지나치게 낮추지 않음)
  const zf = getZoneSpeedFactor(latlng);
  s *= Math.max(0.4, zf.speedFactor); // 횡단보도(0)라도 전체 평균은 40% 유지

  const spd = clamp(s, 10, MAX_SPEED_KPH); // 최소 이동속도 보장
  let sec = distM / (spd * 1000 / 3600);
  // 신호등 대기 (확률적)
  const trafficLightStops = Math.floor(distM / 300); // 300m마다 신호등 1개 가정
  sec += trafficLightStops * (Math.random() < 0.55 ? randUniform(15, 45) : 0);
  // 횡단보도/어린이보호구역 정차
  if (zf.inCrosswalk || zf.inSchool) sec += zf.extraStopSec;
  return sec;
}

// ── 메뉴/주문 ──────────────────────────────────────────────────
const MENU_CONFIG = {
  "1인 세트": {
    desc: "짜장면+군만두, 짬뽕+군만두, 볶음밥+군만두",
    meanCook: 300, stdCook: 40, partialCook: 180, finishingCook: 120, price: 12000, weight: 0.40
  },
  "2인 세트": {
    desc: "면류 2개+탕수육, 면류 2개+깐풍류, 면류 1개+밥류 1개+탕수육",
    meanCook: 420, stdCook: 50, partialCook: 240, finishingCook: 180, price: 24000, weight: 0.35
  },
  "3인 세트": {
    desc: "면류 3개+탕수육+사이드",
    meanCook: 480, stdCook: 60, partialCook: 300, finishingCook: 180, price: 34000, weight: 0.15
  },
  "4인 세트": {
    desc: "면류 4개+탕수육 대+사이드",
    meanCook: 540, stdCook: 70, partialCook: 300, finishingCook: 240, price: 45000, weight: 0.10
  }
};
const OTHER_MENU_CONFIG = {
  "김치찌개": { meanCook: 250, stdCook: 40, weight: 0.24 },
  "후라이드치킨": { meanCook: 420, stdCook: 55, weight: 0.20 },
  "아메리카노": { meanCook: 80, stdCook: 16, weight: 0.14 },
  "떡볶이": { meanCook: 190, stdCook: 28, weight: 0.18 },
  "초밥세트": { meanCook: 340, stdCook: 48, weight: 0.14 },
  "피자": { meanCook: 420, stdCook: 60, weight: 0.10 }
};
function randomMenu(isReference) {
  const cfg = isReference ? MENU_CONFIG : OTHER_MENU_CONFIG;
  let r = Math.random(), cumul = 0;
  for (const [name, c] of Object.entries(cfg)) { cumul += c.weight; if (r <= cumul) return { name, cfg: c }; }
  const e = Object.entries(cfg); return { name: e[0][0], cfg: e[0][1] };
}
function kitchenFactorByStore(restaurant) {
  if (!restaurant) return 1.0;
  if (restaurant.isReference) return 1.12;
  return restaurant.kitchenFactor || 1.0;
}

// ── Order 클래스 ───────────────────────────────────────────────
class Order {
  constructor(isReference) {
    this.id = orderIdCounter++;
    this.isReferenceOrder = isReference;
    const menuData = randomMenu(isReference);
    this.menu = menuData.name;
    this.menuCfg = menuData.cfg;
    this.deliveryFee = randInt(2000, 4200);
    this.customerLatlng = randNearCenter(HWAGOK_CENTER, 5.5);
    this.restaurant = null;
    this.cookTimeSec = null;

    // 조리 전략 관련 필드
    this.cookStrategy = null;       // "즉시조리" | "배차후조리" | "부분조리"
    this.cookStartSec = null;       // 조리 시작 시각
    this.partialCookDoneSec = null; // 부분 조리 완료 시각
    this.finishCookStartSec = null; // 마무리 조리 시작 시각
    this.cookDoneSec = null;        // 최종 조리 완료 시각

    this.createdSec = simSec;
    this.promiseTimeSec = getPromiseTimeSec(); // 날씨별 약속시간
    this.assignedSec = null;
    this.riderArriveSec = null;
    this.pickupSec = null;
    this.deliveredSec = null;
    this.status = "pending";
    this.assignedRider = null;
    this.reassignAfter = null;
    this.detourSec = 0;
    this.isMultiStop = false;
    // 보상 관련 필드 (Ft, Wt, Dt, rt)
    this.foodWaitSec = null;   // Ft: 조리 완료 후 픽업까지 음식 대기
    this.riderWaitSec = null;  // Wt: 라이더 도착 후 음식 완료까지 대기
    this.rewardRt = null;      // rt = -(3Ft + 2Wt + 5Dt)

    const markerColor = isReference ? "#ef4444" : "#9094b8";
    this.marker = L.circleMarker(this.customerLatlng, {
      radius: isReference ? 8 : 6, color: markerColor,
      fillColor: markerColor, fillOpacity: isReference ? 0.9 : 0.65, weight: 2
    }).addTo(map).bindPopup(`<b>주문 #${this.id}</b>${isReference ? ' <span style="color:#f59e0b">★기준</span>' : ' <span style="color:#9094b8">타매장</span>'}<br>${this.menu}`);
  }

  get deadlineSec() { return this.createdSec + this.promiseTimeSec; }
  get isDelayed() { return this.deliveredSec != null && this.deliveredSec > this.deadlineSec; }
  get leadTimeSec() { return this.deliveredSec != null ? this.deliveredSec - this.createdSec : null; }
  // Wt: 라이더 도착 후 음식 완료까지 대기 (KPI 표시용)
  get storeWaitTimeSec() {
    if (this.riderArriveSec == null) return 0;
    if (this.cookDoneSec != null) return Math.max(0, this.cookDoneSec - this.riderArriveSec);
    return Math.max(0, (this.pickupSec ?? this.riderArriveSec) - this.riderArriveSec);
  }
  get customerDelaySec() {
    if (this.deliveredSec == null) return 0;
    return Math.max(0, this.deliveredSec - this.deadlineSec);
  }
  removeMarker() { if (this.marker) { map.removeLayer(this.marker); this.marker = null; } }
}

// ── Rider 클래스 (피로도 제거, 순수 시간/거리 기반) ─────────────
class Rider {
  constructor(latlng) {
    this.id = riderIdCounter++;
    this.name = `라이더 ${this.id}`;
    this.latlng = [...latlng];
    this.baseSpeedKph = randUniform(20, 48); // 최대 80 km/h 기반
    this.acceptBias = randUniform(-0.55, 0.35);
    this.status = "idle";
    this.orders = [];
    this.targetOrderIds = [];
    this.idleSec = 0;
    this.anim = null;
    this.polyline = null;
    this.roamTimer = null;

    this.iconEl = document.createElement("div");
    this.iconEl.className = "map-rider-icon";
    this.iconEl.textContent = "🏍️";

    this.marker = L.marker(this.latlng, {
      icon: L.divIcon({ html: this.iconEl, className: "", iconSize: [26, 26], iconAnchor: [13, 13] }),
      zIndexOffset: 600
    }).addTo(map).bindPopup(() => this._popup());
  }

  // 현재 위치 기준 실효 속도
  get currentSpeedKph() { return calcRiderSpeedKph(this.latlng, this.baseSpeedKph); }

  travelSec(distM) { return calcTravelSec(this.latlng, distM, this.baseSpeedKph); }

  _popup() {
    const lbl = { idle: "대기중", roaming: "자율이동", to_pickup: "픽업이동", waiting_at_store: "조리대기", delivering: "배달중" };
    return `<b>${this.name}</b><br>상태: ${lbl[this.status] || this.status}<br>주문: ${this.orders.length}/2<br>속도: ${this.currentSpeedKph.toFixed(0)} km/h`;
  }

  setStatus(s) {
    this.status = s;
    this.iconEl.className = "map-rider-icon" + ((s !== "idle" && s !== "roaming") ? " busy" : "");
    renderRiderList();
  }

  stopAll() {
    if (this.anim) { this.anim.cancel(); this.anim = null; }
    if (this.polyline) { map.removeLayer(this.polyline); this.polyline = null; }
    if (this.roamTimer) { clearTimeout(this.roamTimer); this.roamTimer = null; }
    this.latlng = [this.marker.getLatLng().lat, this.marker.getLatLng().lng];
  }

  async moveTo(target, color, durationMs, onDone, opts = {}) {
    const route = await fetchRoute(this.latlng, target);
    const path = resamplePath(route.path, 60);
    if (this.polyline) map.removeLayer(this.polyline);
    this.polyline = L.polyline(path, { color, weight: 3, opacity: 0.75, ...(opts.dashArray ? { dashArray: opts.dashArray } : {}) }).addTo(map);
    this.anim = animateMarker(this.marker, path, durationMs, () => {
      this.latlng = [...target];
      if (this.polyline) { map.removeLayer(this.polyline); this.polyline = null; }
      this.anim = null;
      if (onDone) onDone();
    }, (p) => { this.latlng = [p[0], p[1]]; });
    return route;
  }

  async startRoaming() {
    if (this.orders.length > 0) return;
    this.setStatus("roaming");
    const cl = CLUSTERS[Math.floor(Math.random() * CLUSTERS.length)];
    const dest = randNearCenter(cl.center, 0.55);
    try {
      const route = await fetchRoute(this.latlng, dest);
      if (this.orders.length > 0) return;
      const path = resamplePath(route.path, 28);
      if (this.polyline) map.removeLayer(this.polyline);
      this.polyline = L.polyline(path, { color: "#374151", weight: 1.5, opacity: 0.4, dashArray: "4 8" }).addTo(map);
      const durMs = simSecToMs(Math.max(12, route.durSec / 8));
      this.anim = animateMarker(this.marker, path, durMs, () => {
        this.latlng = [...dest];
        if (this.polyline) { map.removeLayer(this.polyline); this.polyline = null; }
        this.anim = null;
        if (!this.orders.length) this.roamTimer = setTimeout(() => { this.roamTimer = null; this.startRoaming(); }, simSecToMs(randUniform(10, 30)));
      }, (p) => { this.latlng = [p[0], p[1]]; });
    } catch (_) {
      if (!this.orders.length) this.roamTimer = setTimeout(() => { this.roamTimer = null; this.startRoaming(); }, 3000);
    }
  }

  async dispatchTo(restaurant, ordersToPickup) {
    this.stopAll();
    ordersToPickup.forEach(o => { o.assignedRider = this; o.assignedSec = simSec; o.status = "assigned"; o.restaurant = restaurant; });
    this.orders.push(...ordersToPickup);
    this.targetOrderIds = ordersToPickup.map(order => order.id);
    this.setStatus("to_pickup");

    const distM = distMeters(this.latlng, restaurant.latlng);
    const travelSec = this.travelSec(distM);
    ordersToPickup.forEach(o => { if (o.isReferenceOrder && restaurant.isReference) log("rider", `[배차] 주문 ${o.id} / ${this.name} 기준매장 이동 중 (${(distM / 1000).toFixed(2)}km)`); });

    await this.moveTo(restaurant.latlng, "#f59e0b", simSecToMs(travelSec), () => {
      ordersToPickup.forEach(o => { o.riderArriveSec = simSec; });
      this.setStatus("waiting_at_store");
      this._waitAndPickup(ordersToPickup);
    });
  }

  async dispatchMultiStop(stops, allOrders) {
    this.stopAll();
    allOrders.forEach(o => { o.assignedRider = this; o.assignedSec = simSec; o.status = "assigned"; o.isMultiStop = true; });
    this.orders.push(...allOrders);
    this.setStatus("to_pickup");
    const hasRef = allOrders.some(o => o.isReferenceOrder);
    const routeStops = await stops;
    if (hasRef) log("rider", `${this.name} 멀티스톱(경유): ${routeStops.map(s => s.restaurant.name).join(" → ")}`);
    await this._visitStopsSequentially(routeStops, 0);
  }

  async _visitStopsSequentially(stops, index) {
    if (index >= stops.length) { this.setStatus("delivering"); this._deliverNext(); return; }
    const stop = stops[index];
    const restaurant = stop.restaurant;
    const ordersAtStop = stop.orders;
    this.targetOrderIds = ordersAtStop.map(order => order.id);
    const distM = distMeters(this.latlng, restaurant.latlng);
    const travelSec = this.travelSec(distM);

    await this.moveTo(restaurant.latlng, restaurant.isReference ? "#f59e0b" : "#a78bfa", simSecToMs(travelSec), () => {
      ordersAtStop.forEach(o => { o.riderArriveSec = simSec; o.restaurant = restaurant; });
      this.setStatus("waiting_at_store");
      this._waitAndPickup(ordersAtStop, () => {
        this.setStatus("to_pickup");
        this._visitStopsSequentially(stops, index + 1);
      });
    }, { dashArray: restaurant.isReference ? undefined : "8 6" });
  }

  _waitAndPickup(orders, onPickup = null) {
    const readyTimes = orders.map(getCookDoneSec);
    const congestion = { normal: 1, high: 1.08, severe: 1.14 }[currentCongestionLevel()];
    const waitFactor = (orders.length >= 2 ? 1.07 : 1) * congestion;
    const pickupTime = simSec + Math.max(0, Math.max(...readyTimes) - simSec) * waitFactor;
    const timer = setInterval(() => {
      if (simFinished) { clearInterval(timer); return; }
      if (!simRunningInternal) return;
      orders.forEach((order, index) => {
        if (order.status !== "cancelled" && simSec >= readyTimes[index]) order.cookDoneSec = readyTimes[index];
      });
      if (simSec < pickupTime) return;
      clearInterval(timer);
      orders.filter(order => order.status !== "cancelled").forEach(order => {
        order.pickupSec = simSec;
        order.status = "delivering";
        if (order.isReferenceOrder) log("rider", `[픽업] 주문 ${order.id} / 픽업=${fmtHHMM(simSec)}`);
      });
      if (onPickup) onPickup();
      else {
        this.setStatus("delivering");
        this._deliverNext();
      }
    }, TICK_MS);
  }

  _deliverNext() {
    if (this.orders.length === 0) { this._becomeIdle(); return; }
    const delivering = this.orders.filter(o => o.status === "delivering");
    if (delivering.length === 0) { this._becomeIdle(); return; }
    const order = delivering.sort((a, b) => distMeters(this.latlng, a.customerLatlng) - distMeters(this.latlng, b.customerLatlng))[0];
    const distM = distMeters(this.latlng, order.customerLatlng);
    const travelSec = this.travelSec(distM);

this.targetOrderIds = [order.id];
this.moveTo(order.customerLatlng, "#34d399", simSecToMs(travelSec), () => {
  // 고객 인계시간 추가
  const handoffSec = randUniform(120, 300);

  setTimeout(() => {
    order.deliveredSec = simSec;
    order.status = "done";

    finalizeCompletedOrder(order);

    const idx = activeOrders.findIndex(o => o.id === order.id);
    if (idx !== -1) activeOrders.splice(idx, 1);

    const i2 = this.orders.findIndex(o => o.id === order.id);
    if (i2 !== -1) this.orders.splice(i2, 1);

    order.removeMarker();
    updateKPI();

    if (this.orders.some(o => o.status === "delivering")) {
      this._deliverNext();
    } else {
      this._becomeIdle();
    }

  }, simSecToMs(handoffSec));
});
  }

  _becomeIdle() {
    this.targetOrderIds = [];
    this.setStatus("idle");
    setTimeout(() => this.startRoaming(), simSecToMs(randUniform(5, 14)));
  }
}

// ── 배차 ───────────────────────────────────────────────────────
function directionSimilarity(rider, restaurant) {
  if (rider.orders.length === 0) return 0;
  const dest = rider.orders[rider.orders.length - 1].customerLatlng;
  const ax = dest[0] - rider.latlng[0], ay = dest[1] - rider.latlng[1];
  const bx = restaurant.latlng[0] - rider.latlng[0], by = restaurant.latlng[1] - rider.latlng[1];
  const magA = Math.hypot(ax, ay), magB = Math.hypot(bx, by);
  if (magA === 0 || magB === 0) return 0;
  return (ax * bx + ay * by) / (magA * magB);
}
function scoreRider(rider, order, restaurant) {
  const revenue = order.deliveryFee + order.menuCfg.price * 0.05;
  const pickDist = distMeters(rider.latlng, restaurant.latlng);
  const dirBonus = rider.orders.length > 0 ? directionSimilarity(rider, restaurant) : 0;
  let penalty = 0;
  if (pickDist > 1200) penalty += 0.18;
  if (pickDist > 1800) penalty += 0.16;
  if (currentCongestionLevel() === "high") penalty += 0.12;
  if (currentCongestionLevel() === "severe") penalty += 0.22;
  return (revenue * ALPHA) - (pickDist * BETA) + (dirBonus * DELTA) + rider.acceptBias - penalty;
}
function findNearestOtherRestaurant(latlng) {
  return otherRestaurants.reduce((best, r) => distMeters(latlng, r.latlng) < distMeters(latlng, best.latlng) ? r : best, otherRestaurants[0]);
}
async function findOptimalMultiStopRoute(rider, refRest, refOrder, otherRest, otherOrder) {
  const rA1 = await fetchRoute(rider.latlng, refRest.latlng);
  const rA2 = await fetchRoute(refRest.latlng, otherRest.latlng);
  const rB1 = await fetchRoute(rider.latlng, otherRest.latlng);
  const rB2 = await fetchRoute(otherRest.latlng, refRest.latlng);
  const totalA = rA1.durSec + rA2.durSec, totalB = rB1.durSec + rB2.durSec;
  const directRef = await fetchRoute(rider.latlng, refRest.latlng);
  const directOther = await fetchRoute(rider.latlng, otherRest.latlng);
  refOrder.detourSec = Math.max(0, Math.min(totalA, totalB) - directRef.durSec);
  otherOrder.detourSec = Math.max(0, Math.min(totalA, totalB) - directOther.durSec);
  if (totalA <= totalB) return [{ restaurant: refRest, orders: [refOrder] }, { restaurant: otherRest, orders: [otherOrder] }];
  return [{ restaurant: otherRest, orders: [otherOrder] }, { restaurant: refRest, orders: [refOrder] }];
}
// 조리 전략 결정 함수
function decideCookStrategy(order, restaurant, riderDistM) {
  const cfg = order.menuCfg;
  if (!cfg.partialCook || !cfg.finishingCook) return "즉시조리";
  const estRiderArrSec = riderDistM / (28 * 1000 / 3600);
  const totalCook = order.cookTimeSec;
  const partial = cfg.partialCook * kitchenFactorByStore(restaurant);
  if (estRiderArrSec > totalCook + 60) return "배차후조리";
  if (estRiderArrSec > partial + 30) return "부분조리";
  return "즉시조리";
}
//지피티 말 듣고 추가
function makeCookPlan(strategy, eta, cook, partial, finish) {
  if (strategy === "부분조리") {
    const finishStart = Math.max(partial, eta - finish);
    return { start: 0, finishStart, done: finishStart + finish };
  }
  const start = strategy === "배차후조리" ? Math.max(0, eta - cook - 30) : 0;
  return { start, done: start + cook };
}

function splitCookTime(cook, menu) {
  const partial = cook * menu.partialCook / (menu.partialCook + menu.finishingCook);
  return { partial, finish: cook - partial };
}

function getCookDoneSec(order) {
  if (order.cookStrategy === "부분조리") {
    return order.finishCookStartSec + splitCookTime(order.cookTimeSec, order.menuCfg).finish;
  }
  return order.cookStartSec != null
    ? order.cookStartSec + order.cookTimeSec
    : order.createdSec + order.cookTimeSec;
}
//이것도 코드 추가(상태전이)
function getStateTuple(order, etaSec = null) {
  // 보고서 기준 상태: s_t = (R_t, C_t, O_t, P_t)
  // R_t: 반경 3km 이내 배차 가능한 라이더 수 6단계
  const availableRiders = riders.filter(r => !r.orders.length &&
    distMeters(r.latlng, REFERENCE_STORE.latlng) <= DISPATCH_RADIUS_M).length;
  let Rt = 6;
  if (availableRiders <= 2) Rt = 1;
  else if (availableRiders <= 5) Rt = 2;
  else if (availableRiders <= 8) Rt = 3;
  else if (availableRiders <= 12) Rt = 4;
  else if (availableRiders <= 16) Rt = 5;

  // C_t: 이번 주문 기준 예상 조리 완료시간 5단계
  const cookSecForState = order?.cookTimeSec || (order?.menuCfg?.meanCook || 420);
  const cookMin = cookSecForState / 60;
  let Ct = 5;
  if (cookMin <= 5) Ct = 1;
  else if (cookMin <= 7) Ct = 2;
  else if (cookMin <= 9) Ct = 3;
  else if (cookMin <= 12) Ct = 4;

  // O_t: 현재 주방 혼잡도 4단계
  const refActive = activeOrders.filter(o => o.isReferenceOrder).length;
  let Ot = 1;
  if (refActive >= 3 && refActive <= 5) Ot = 2;
  else if (refActive >= 6 && refActive <= 8) Ot = 3;
  else if (refActive >= 9) Ot = 4;

  // P_t: 시간대 3단계
  let Pt = 1;
  if (isLunchPeak()) Pt = 2;
  else if (isDinnerPeak()) Pt = 3;

  return { Rt, Ct, Ot, Pt };
}
function prepareOrder(order, restaurant) {
  order.restaurant = restaurant;

  if (!order.cookTimeSec) {
    let cookBase = randNormal(order.menuCfg.meanCook, order.menuCfg.stdCook);
    cookBase *= kitchenFactorByStore(restaurant);
    if (isPeak()) cookBase *= 1.08;
    if (currentWeather === "rain") cookBase *= 1.05;
    if (currentWeather === "windy") cookBase *= 1.02;
    if (currentWeather === "cloudy") cookBase *= 1.01;
    if (currentCongestionLevel() === "high") cookBase *= 1.06;
    if (currentCongestionLevel() === "severe") cookBase *= 1.12;
    order.cookTimeSec = Math.max(70, Math.round(cookBase));
  }
}

function planReferenceOrder(order, restaurant, rider) {
  if (!order.isReferenceOrder || order.cookStrategy) return;
  const distance = distMeters(rider.latlng, restaurant.latlng);
  const eta = rider.travelSec(distance);
  order.stateTuple = getStateTuple(order, eta);
  order.cookStrategy = decideCookStrategy(order, restaurant, distance, eta);
  const { partial, finish } = splitCookTime(order.cookTimeSec, order.menuCfg);
  const plan = makeCookPlan(order.cookStrategy, eta, order.cookTimeSec, partial, finish);
  order.cookStartSec = simSec + plan.start;
  if (plan.finishStart != null) {
    order.partialCookDoneSec = simSec + partial;
    order.finishCookStartSec = simSec + plan.finishStart;
  }
  log("order", `[전략] 주문 ${order.id} / 선택 전략=${order.cookStrategy} / 조리 ${fmtMin(order.cookTimeSec)}분`);
  log("order", `[조리] 주문 ${order.id} / 시작 예정=${fmtHHMM(order.cookStartSec)} / 완료 예정=${fmtHHMM(simSec + plan.done)}`);
}

async function tryDispatch(order) {
  if (!["pending", "waiting_reassign"].includes(order.status)) return false;
  if (order.status === "waiting_reassign" && order.reassignAfter != null && simSec < order.reassignAfter) return false;

  const restaurant = order.isReferenceOrder ? REFERENCE_STORE : findNearestOtherRestaurant(order.customerLatlng);
  prepareOrder(order, restaurant);

  const allInRadius = riders.filter(r => distMeters(r.latlng, restaurant.latlng) <= DISPATCH_RADIUS_M);
  const candidates = allInRadius.filter(r => !r.orders.length);

  // 배차 실패 사유 분석
  if (candidates.length === 0) {
    if (order.isReferenceOrder) {
      let failReason;
      if (allInRadius.length === 0) {
        failReason = currentWeather === "rain"
          ? "악천후로 인한 배차 지연 (반경 내 라이더 없음)"
          : "반경 내 가용 라이더 없음";
      } else if (allInRadius.every(r => r.orders.length)) {
        failReason = "반경 내 라이더가 모두 배달 중";
      } else {
        failReason = "배차 가능 라이더 없음 (기타 사유)";
      }
      log("system", `#${order.id} ★기준 배차 시도 실패 – ${failReason}`);
    }
    return false;
  }

  let best = null, bestScore = -Infinity;
  const sensitivity = isPeak() ? 2.2 : 2.0;
  for (const r of candidates) {
    const score = scoreRider(r, order, restaurant);
    const prob = sigmoid(score * sensitivity);
    if (Math.random() < prob && score > bestScore) { best = r; bestScore = score; }
  }
  if (!best) {
    if (order.isReferenceOrder) log("system", `#${order.id} ★기준 배차 시도 실패 – 탐색 시간 초과 (모든 후보 수락 거부)`);
    return false;
  }

  planReferenceOrder(order, restaurant, best);

  if (best.orders.length === 0 && order.isReferenceOrder) {
    const bundleCandidate = activeOrders.find(o =>
      o.id !== order.id && o.status === "pending" && !o.isReferenceOrder &&
      distMeters(restaurant.latlng, findNearestOtherRestaurant(o.customerLatlng).latlng) < 1800
    );
    if (bundleCandidate && Math.random() < MULTISTOP_PROB) {
      bundleCandidate.status = "assigned";
      const otherRest = findNearestOtherRestaurant(bundleCandidate.customerLatlng);
      prepareOrder(bundleCandidate, otherRest);
      const stops = findOptimalMultiStopRoute(best, restaurant, order, otherRest, bundleCandidate);
      log("rider", `[배차] 주문 ${order.id} / 배차 성공 / ${best.name}(멀티스톱) / ${fmtHHMM(simSec)}`);
      await best.dispatchMultiStop(stops, [order, bundleCandidate]);
      return true;
    }
  }

  const pickupOrders = [order];
  if (best.orders.length === 0) {
    const sameArea = activeOrders.filter(o =>
      o.id !== order.id && o.status === "pending" &&
      o.isReferenceOrder === order.isReferenceOrder &&
      distMeters(restaurant.latlng, o.customerLatlng) < 1500
    );
    if (sameArea.length > 0 && Math.random() < SAME_AREA_BUNDLE_PROB) {
      const bundledOrder = sameArea[0];
      prepareOrder(bundledOrder, restaurant);
      planReferenceOrder(bundledOrder, restaurant, best);
      bundledOrder.status = "assigned";
      pickupOrders.push(bundledOrder);
    }
  }
  if (order.isReferenceOrder) log("rider", `[배차] 주문 ${order.id} / 배차 성공 / ${best.name} / ${fmtHHMM(simSec)}`);
  await best.dispatchTo(restaurant, pickupOrders);
  return true;
}

// ── 주문 생성/완료/취소 ────────────────────────────────────────
function scheduleNextOrder() {
  const mode = currentOrderMode();
  nextOrderSec = simSec + randUniform(mode.minSec, mode.maxSec);
}
// maybeChangeWeather() 제거됨 – 하루 날씨 고정 정책
function updateWeatherOverlay() {
  const overlay = document.getElementById("weather-overlay");
  if (currentWeather === "rain") { overlay.className = "weather-overlay rain"; }
  else if (currentWeather === "windy") { overlay.className = "weather-overlay windy"; }
  else { overlay.className = "weather-overlay hidden"; }
  const wd = document.getElementById("weather-display");
  if (wd) wd.textContent = WEATHER_LABELS[currentWeather] || "☀ 맑음";
}
function spawnOrder(forceReference = false) {
  const mode = currentOrderMode();
  const burstCount = !forceReference && Math.random() < mode.burstProb ? randInt(2, 3) : 1;
  for (let i = 0; i < burstCount; i++) {
    const isReference = forceReference || Math.random() < refOrderRatio;
    const o = new Order(isReference);
    activeOrders.push(o);
    // 기준매장 주문 [주문] 로그
    if (isReference) {
      // 주문 생성 시점에는 아직 실제 조리시간과 라이더 ETA가 확정되지 않았으므로
      // stateTuple은 확정 저장하지 않는다. 실제 학습 상태는 배차 후보가 정해진 뒤 tryDispatch에서 저장한다.
      const st = getStateTuple(o);
      o.previewStateTuple = st;

      log("order", `[주문] ${fmtHHMM(o.createdSec)} 주문 ${o.id} 발생 / ${o.menu} / st예비≈(${st.Rt},${st.Ct},${st.Ot},${st.Pt},${st.Et})`);
      
    }
    let retries = 0;
    const attempt = async () => {
      const ok = await tryDispatch(o);
      if (!ok && ["pending", "waiting_reassign"].includes(o.status) && retries++ < 20) {
        if (o.isReferenceOrder) log("system", `#${o.id} ★기준 배차 재시도 ${retries}회차 (${fmtMin(DISPATCH_RETRY_BASE_SEC + retries * DISPATCH_RETRY_STEP_SEC)}분 후)`);
        setTimeout(attempt, simSecToMs(DISPATCH_RETRY_BASE_SEC + retries * DISPATCH_RETRY_STEP_SEC));
      } else if (!ok && ["pending", "waiting_reassign"].includes(o.status)) {
        // 최종 실패 사유 결정
        const restaurant = o.isReferenceOrder ? REFERENCE_STORE : findNearestOtherRestaurant(o.customerLatlng);
        const allInRadius = riders.filter(r => distMeters(r.latlng, restaurant.latlng) <= DISPATCH_RADIUS_M);
        let finalReason;
        if (allInRadius.length === 0 && (currentWeather === "rain" || currentWeather === "windy")) {
          finalReason = "악천후로 인한 배차 지연 – 반경 내 라이더 없음";
        } else if (allInRadius.length === 0) {
          finalReason = "반경 내 가용 라이더 없음";
        } else if (allInRadius.every(r => r.orders.length)) {
          finalReason = "반경 내 라이더가 모두 배달 중";
        } else {
          finalReason = "탐색 시간 초과 (재시도 한도 초과)";
        }
        cancelOrder(o, finalReason);
      }
    };
    attempt();
  }
  scheduleNextOrder();
}
function cancelOrder(order, reason) {
  order.status = "cancelled";
  cancelledOrders.push(order);
  const idx = activeOrders.findIndex(o => o.id === order.id);
  if (idx !== -1) activeOrders.splice(idx, 1);
  order.removeMarker();
  if (order.isReferenceOrder) log("system", `#${order.id} ★기준 주문 취소 – ${reason}`);
  updateKPI();
}
function finalizeCompletedOrder(order) {
  completedOrders.push(order);
  completedCount++;
  totalLeadSec += order.leadTimeSec || 0;
  if (order.isDelayed) { delayedCount++; totalCustomerDelaySec += order.customerDelaySec; }

  if (order.isReferenceOrder) {
    // Ft: 조리 완료 후 픽업까지 음식 대기시간
    const ft = (order.cookDoneSec != null && order.pickupSec != null)
      ? Math.max(0, order.pickupSec - order.cookDoneSec) : 0;
    // Wt: 라이더 도착 후 음식 완료까지 라이더 대기시간
    const wt = (order.riderArriveSec != null && order.cookDoneSec != null)
      ? Math.max(0, order.cookDoneSec - order.riderArriveSec) : 0;
    // Dt: 고객 지연시간
    const dt = order.customerDelaySec;
    // 보고서 기준 보상식: rt = -(3Ft + 2Wt + 5Dt) [분 단위]
    const ftMin = ft / 60, wtMin = wt / 60, dtMin = dt / 60;
    const rt = -(3 * ftMin + 2 * wtMin + 5 * dtMin);

    order.foodWaitSec = ft;
    order.riderWaitSec = wt;
    order.rewardRt = rt;

    refCompletedCount++;
    refTotalLeadSec += order.leadTimeSec || 0;
    refTotalStoreWaitSec += wt;
    totalStoreWaitSec += wt;
    if (order.isDelayed) { refDelayedCount++; refTotalCustomerDelaySec += dt; }
    refTotalFoodWaitSec += ft;
    refTotalRiderWaitSec += wt;
    refTotalReward += rt;
    totalFoodWaitSec += ft;
    totalRiderWaitSec += wt;
    totalReward += rt;

    // [배달] / [결과] 로그
    log("order", `[배달] 주문 ${order.id} / 고객 도착=${fmtHHMM(simSec)} / 완료`);
    log("order", `[결과] 주문 ${order.id} / 음식대기=${fmtMinI(ft)}분 / 라이더대기=${fmtMinI(wt)}분 / 고객지연=${fmtMinI(dt)}분 / 보상=${rt.toFixed(1)}`);
  }
}

// ── 라이더 수 조절 ─────────────────────────────────────────────
function adjustRiderCount() {
  const [lo, hi] = isPeak() ? RIDER_PEAK : RIDER_NORMAL;
  let target = randInt(lo, hi);
  if (currentWeather !== "clear") target += 1;
  const diff = target - riders.length;
  if (diff > 0) {
    for (let i = 0; i < diff; i++) {
      const cl = CLUSTERS[i % CLUSTERS.length];
      const pos = randNearCenter(cl.center, 0.9);
      const r = new Rider(pos);
      riders.push(r);
      setTimeout(() => r.startRoaming(), i * 600);
    }
  } else if (diff < 0) {
    const removable = riders.filter(r => r.status === "idle" && r.orders.length === 0).slice(0, Math.min(-diff, riders.length));
    removable.forEach(r => { r.stopAll(); map.removeLayer(r.marker); riders = riders.filter(x => x.id !== r.id); });
  }
  renderRiderList();
}

// ── UI / KPI ───────────────────────────────────────────────────
const elSimTime = document.getElementById("sim-time-display");
const elElapsed = document.getElementById("elapsed-time");
const elPeriod = document.getElementById("time-period");
const elPeakBadge = document.getElementById("peak-badge");
const elRiderCount = document.getElementById("rider-count");
const elRiderList = document.getElementById("rider-status-list");
const elLogBox = document.getElementById("log-box");

const kpiEls = {
  completed: document.getElementById("kpi-completed"),
  avgLead: document.getElementById("kpi-avg-lead"),
  avgWait: document.getElementById("kpi-avg-wait"),
  avgDelay: document.getElementById("kpi-avg-delay"),
  refActive: document.getElementById("kpi-ref-active"),
  refAvgLead: document.getElementById("kpi-ref-avg-lead"),
  refCompleted: document.getElementById("kpi-ref-completed"),
  refAvgWait: document.getElementById("kpi-ref-avg-wait"),
  refAvgDelay: document.getElementById("kpi-ref-avg-delay")
};

function updateTimeUI() {
  elSimTime.textContent = formatTime(simSec);
  const e = Math.floor(simSec);
  elElapsed.textContent = e < 60 ? `${e}초` : e < 3600 ? `${Math.floor(e / 60)}분 ${e % 60}초` : `${Math.floor(e / 3600)}시간 ${Math.floor((e % 3600) / 60)}분`;
  elPeriod.textContent = `${timePeriodLabel()}`;
  if (isPeak()) { elPeakBadge.textContent = "🔥 피크"; elPeakBadge.className = "badge badge-peak"; }
  else { elPeakBadge.textContent = "비피크"; elPeakBadge.className = "badge badge-normal"; }
  const hudEl = document.getElementById("speed-hud-label");
  if (hudEl) hudEl.textContent = `현재 배속: ${simSpeed}× | 최대 80 km/h | 배속 최대 100×`;
  const autoSpeedEl = document.getElementById("auto-speed-display");
  if (autoSpeedEl) autoSpeedEl.textContent = `${simSpeed}×`;
}
function updateKPI() {
  kpiEls.completed.textContent = completedCount;
  kpiEls.avgLead.textContent = completedCount > 0 ? fmtMin(totalLeadSec / completedCount) : "-";
  kpiEls.avgWait.textContent = completedCount > 0 ? fmtMin(totalStoreWaitSec / completedCount) : "-";
  kpiEls.avgDelay.textContent = delayedCount > 0 ? fmtMin(totalCustomerDelaySec / delayedCount) : "0.0";
  kpiEls.refActive.textContent = activeOrders.filter(o => o.isReferenceOrder).length;
  kpiEls.refAvgLead.textContent = refCompletedCount > 0 ? fmtMin(refTotalLeadSec / refCompletedCount) : "-";
  kpiEls.refCompleted.textContent = refCompletedCount;
  kpiEls.refAvgWait.textContent = refCompletedCount > 0 ? fmtMin(refTotalStoreWaitSec / refCompletedCount) : "-";
  kpiEls.refAvgDelay.textContent = refDelayedCount > 0 ? fmtMin(refTotalCustomerDelaySec / refDelayedCount) : "0.0";
}

const STATE_LABEL = { idle: "대기", roaming: "자율이동", to_pickup: "픽업이동", waiting_at_store: "조리대기", delivering: "배달중" };
function renderRiderList() {
  elRiderCount.textContent = riders.length;
  elRiderList.innerHTML = "";
  riders.forEach(r => {
    const div = document.createElement("div");
    const refCount = r.orders.filter(o => o.isReferenceOrder).length;
    const otherCount = r.orders.length - refCount;
    let orderLabel = "";
    if (r.orders.length > 0) { const parts = []; if (refCount > 0) parts.push(`★${refCount}`); if (otherCount > 0) parts.push(`○${otherCount}`); orderLabel = `📦 ${parts.join("+")}`; }
    div.className = "rider-item";
    div.innerHTML = `<div class="rider-dot dot-${r.status}"></div><span class="rider-name">${r.name}</span><span class="rider-state state-${r.status}">${STATE_LABEL[r.status] || r.status}</span><span class="rider-spd">${r.currentSpeedKph.toFixed(0)}km/h</span><span class="rider-orders">${orderLabel}</span>`;
    elRiderList.appendChild(div);
  });
}

// ── 로그 ───────────────────────────────────────────────────────
let logFilter = "all";
function log(cat, msg) {
  allLogs.unshift({ time: formatTime(simSec), cat, msg });
  if (allLogs.length > 700) allLogs.pop();
  renderLogs();
}
function renderLogs() {
  const filtered = logFilter === "all" ? allLogs : allLogs.filter(e => e.cat === logFilter);
  elLogBox.innerHTML = "";
  filtered.slice(0, 120).forEach(e => {
    const div = document.createElement("div");
    div.className = `log-entry log-${e.cat}`;
    div.innerHTML = `<span class="log-time">${e.time}</span><span class="log-msg"> ${e.msg}</span>`;
    elLogBox.appendChild(div);
  });
}
document.querySelectorAll(".log-filter-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    logFilter = btn.dataset.filter;
    document.querySelectorAll(".log-filter-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    renderLogs();
  });
});

// ── 메인 루프 ──────────────────────────────────────────────────
// 자동 배속: 11시간(39600초) 영업을 1시간(실제 3600초) 내 완료
// 필요 배속 = 39600/3600 = 11× 이상 → 최대 10×로 제한 (버튼 선택 우선)
const AUTO_MIN_SPEED = 10; // 자동 조정 최소 권장 배속

function tick() {
  const delta = TICK_SIM_BASE * simSpeed;
  simSec += delta;

  // 영업 종료 (22:00 = simSec >= 11*3600)
  if (simSec >= SIM_TOTAL_SEC) {
    simSec = SIM_TOTAL_SEC;
    pauseSim();
    simFinished = true;
    log("system", "✅ 하루 영업 종료 (22:00). 결과를 저장하세요.");
    const saveBtn = document.getElementById("save-result-btn");
    if (saveBtn) saveBtn.disabled = false;
    updateKPI();
    updateTimeUI();
    return;
  }

  riders.forEach(r => { if (r.status === "idle") r.idleSec += delta; });
  // maybeChangeWeather() 제거됨 – 하루 날씨 고정
  if (simSec >= nextOrderSec) spawnOrder();

  const peak = isPeak();
  if (peak !== prevPeakState) {
    prevPeakState = peak;
    riderAdjTimer = 999;
    log("system", peak ? "🔥 피크 타임 시작" : "✅ 피크 종료");
  }

  riderAdjTimer += delta;
  if (riderAdjTimer >= 30) { riderAdjTimer = 0; adjustRiderCount(); }

  updateTimeUI();
  if (Math.floor(simSec) % 2 === 0) updateKitchenDashboard();
}

// ── 컨트롤 ─────────────────────────────────────────────────────
const toggleBtn = document.getElementById("toggle-btn");
let simRunningInternal = false;

function startSim() {
  if (simRunningInternal) return;
  if (!simDayKey) { alert("먼저 날짜를 선택하세요!"); return; }
  simRunningInternal = true;
  simRunning = true;
  toggleBtn.textContent = "⏸ 일시정지";
  toggleBtn.classList.add("running");
  mainInterval = setInterval(tick, TICK_MS);
  log("system", `▶ ${simDayKey} 시뮬레이션 시작 / 날씨: ${WEATHER_LABELS[currentWeather]} (배속 ${simSpeed}×)`);
}
function pauseSim() {
  if (!simRunningInternal) return;
  simRunningInternal = false;
  simRunning = false;
  toggleBtn.textContent = "▶ 재개";
  toggleBtn.classList.remove("running");
  clearInterval(mainInterval);
  mainInterval = null;
  if (!simFinished) log("system", "⏸ 일시정지");
}
function resetSim() {
  pauseSim();
  location.reload();
}

toggleBtn.addEventListener("click", () => simRunningInternal ? pauseSim() : startSim());
document.getElementById("reset-btn").addEventListener("click", resetSim);
document.getElementById("create-order-btn").addEventListener("click", () => {
  if (!simDayKey) { alert("먼저 날짜를 선택하세요!"); return; }
  spawnOrder();
  log("system", "수동 주문 생성");
});
document.querySelectorAll(".speed-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    simSpeed = parseFloat(btn.dataset.speed);
    document.querySelectorAll(".speed-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    log("system", `속도 변경: ${simSpeed}×`);
    updateTimeUI();
  });
});
const refRatioSlider = document.getElementById("ref-ratio-slider");
const refRatioValue = document.getElementById("ref-ratio-value");
if (refRatioSlider) {
  refRatioSlider.addEventListener("input", () => {
    refOrderRatio = parseInt(refRatioSlider.value, 10) / 100;
    if (refRatioValue) refRatioValue.textContent = `${refRatioSlider.value}%`;
  });
}

// ── 결과 저장/조회 (localStorage) ────────────────────────────────
const STORAGE_KEY = "delivery_sim_results_v5";
function getStoredResults() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"); } catch { return {}; }
}
function saveResult() {
  if (!simDayKey) return;
  const results = getStoredResults();
  results[simDayKey] = {
    date: simDayKey,
    savedAt: new Date().toLocaleString("ko-KR"),
    // 전체 KPI
    completedCount,
    activeCount: activeOrders.length,
    avgLeadMin: completedCount > 0 ? (totalLeadSec / completedCount / 60).toFixed(1) : "-",
    avgWaitMin: completedCount > 0 ? (totalStoreWaitSec / completedCount / 60).toFixed(1) : "-",
    avgDelayMin: delayedCount > 0 ? (totalCustomerDelaySec / delayedCount / 60).toFixed(1) : "0.0",
    // 기준매장 KPI
    refAvgLeadMin: refCompletedCount > 0 ? (refTotalLeadSec / refCompletedCount / 60).toFixed(1) : "-",
    refCompletedCount,
    refAvgWaitMin: refCompletedCount > 0 ? (refTotalStoreWaitSec / refCompletedCount / 60).toFixed(1) : "-",
    refAvgDelayMin: refDelayedCount > 0 ? (refTotalCustomerDelaySec / refDelayedCount / 60).toFixed(1) : "0.0",
    weather: currentWeather,
    simSpeedUsed: simSpeed
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(results));
  updateCalendarSavedDots();
  showToast("✅ 결과가 저장되었습니다!");
}
document.getElementById("save-result-btn").addEventListener("click", saveResult);

function showToast(msg) {
  const t = document.getElementById("save-toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.remove("hidden");
  setTimeout(() => t.classList.add("hidden"), 2800);
}

// 결과 모달
document.getElementById("modal-backdrop").addEventListener("click", () => document.getElementById("result-modal").classList.add("hidden"));
document.getElementById("modal-close").addEventListener("click", () => document.getElementById("result-modal").classList.add("hidden"));

function openResultModal() {
  const results = getStoredResults();
  const keys = Object.keys(results).sort();
  const listEl = document.getElementById("result-list");
  if (keys.length === 0) { listEl.innerHTML = '<div class="no-results">저장된 결과가 없습니다.</div>'; }
  else {
    listEl.innerHTML = keys.map(k => {
      const r = results[k];
      return `<div class="result-card">
        <div class="result-date-title">📅 ${r.date} <span class="result-saved-at">${r.savedAt}</span></div>
        <div class="result-kpi-row">
          <div class="result-kpi-block"><div class="rk-label">완료 주문</div><div class="rk-val">${r.completedCount}건</div></div>
          <div class="result-kpi-block"><div class="rk-label">평균 소요</div><div class="rk-val">${r.avgLeadMin}분</div></div>
          <div class="result-kpi-block"><div class="rk-label">평균 대기</div><div class="rk-val">${r.avgWaitMin}분</div></div>
          <div class="result-kpi-block"><div class="rk-label">고객평균지연</div><div class="rk-val">${r.avgDelayMin}분</div></div>
        </div>
        <div class="result-divider">🏠 기준매장 KPI</div>
        <div class="result-kpi-row">
          <div class="result-kpi-block ref"><div class="rk-label">완료 건수</div><div class="rk-val">${r.refCompletedCount}건</div></div>
          <div class="result-kpi-block ref"><div class="rk-label">평균 소요</div><div class="rk-val">${r.refAvgLeadMin}분</div></div>
          <div class="result-kpi-block ref"><div class="rk-label">평균 대기</div><div class="rk-val">${r.refAvgWaitMin}분</div></div>
          <div class="result-kpi-block ref"><div class="rk-label">고객평균지연</div><div class="rk-val">${r.refAvgDelayMin}분</div></div>
        </div>
        <div class="result-meta">날씨: ${WEATHER_LABELS[r.weather] || r.weather} | 배속: ${r.simSpeedUsed}×</div>
      </div>`;
    }).join("");
  }
  document.getElementById("result-modal").classList.remove("hidden");
}

// ── 캘린더 (2026년 3월) ────────────────────────────────────────
const CAL_YEAR = 2026, CAL_MONTH = 3;
function buildCalendar() {
  const grid = document.getElementById("calendar-grid");
  if (!grid) return;
  const dayNames = ["일", "월", "화", "수", "목", "금", "토"];
  let html = '<div class="cal-header">' + dayNames.map(d => `<div class="cal-dow">${d}</div>`).join("") + "</div>";
  html += '<div class="cal-days">';
  const firstDay = new Date(CAL_YEAR, CAL_MONTH - 1, 1).getDay();
  const daysInMonth = new Date(CAL_YEAR, CAL_MONTH, 0).getDate();
  for (let i = 0; i < firstDay; i++) html += '<div class="cal-cell empty"></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const key = `${CAL_YEAR}-${String(CAL_MONTH).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dow = (firstDay + d - 1) % 7;
    const weekend = dow === 0 ? " sunday" : dow === 6 ? " saturday" : "";
    html += `<div class="cal-cell${weekend}" data-key="${key}" id="cal-${key}" onclick="selectDate('${key}')">${d}<span class="cal-dot hidden" id="dot-${key}"></span></div>`;
  }
  html += "</div>";
  grid.innerHTML = html;
  updateCalendarSavedDots();
}
function updateCalendarSavedDots() {
  const results = getStoredResults();
  Object.keys(results).forEach(k => {
    const dot = document.getElementById(`dot-${k}`);
    if (dot) dot.classList.remove("hidden");
  });
}
function selectDate(key) {
  if (simRunningInternal) { alert("시뮬레이션 중에는 날짜를 변경할 수 없습니다. 초기화 후 선택하세요."); return; }
  simDayKey = key;
  // 날짜 기반 하루 고정 날씨 결정
  currentWeather = determineWeatherForDate(key);
  updateWeatherOverlay();
  document.querySelectorAll(".cal-cell").forEach(el => el.classList.remove("selected"));
  const cell = document.getElementById(`cal-${key}`);
  if (cell) cell.classList.add("selected");
  const label = document.getElementById("selected-date-label");
  if (label) {
    const results = getStoredResults();
    const hasSaved = !!results[key];
    label.textContent = `선택: ${key} / 날씨: ${WEATHER_LABELS[currentWeather]}${hasSaved ? " ✅ 저장됨" : " (미실행)"}`;
    if (hasSaved) { label.classList.add("has-saved"); } else { label.classList.remove("has-saved"); }
  }
  // 저장된 날짜는 결과 모달 열기 버튼 표시
  const results2 = getStoredResults();
  if (results2[key]) {
    showToast(`📊 ${key}에 저장된 결과가 있습니다. 결과 보기 버튼을 눌러 확인하세요.`);
  }
  log("system", `📅 ${key} 날짜 선택 / 오늘 날씨: ${WEATHER_LABELS[currentWeather]}`);
  document.getElementById("toggle-btn").disabled = false;
}

// 결과 보기 버튼 (캘린더 하단에 동적 추가)
function addResultViewBtn() {
  const ctrl = document.querySelector(".panel-calendar");
  if (!ctrl) return;
  const btn = document.createElement("button");
  btn.className = "btn-results";
  btn.id = "view-results-btn";
  btn.textContent = "📊 날짜별 결과 보기";
  btn.addEventListener("click", openResultModal);
  ctrl.appendChild(btn);
}

// ── 초기화 ─────────────────────────────────────────────────────
function init() {
  buildCalendar();
  addResultViewBtn();

  const initCount = randInt(5, 7);
  for (let i = 0; i < initCount; i++) {
    const cl = CLUSTERS[i % CLUSTERS.length];
    const pos = randNearCenter(cl.center, 0.95);
    riders.push(new Rider(pos));
  }

  renderRiderList();
  updateTimeUI();
  updateKPI();
  scheduleNextOrder();
  riders.forEach((r, i) => setTimeout(() => r.startRoaming(), i * 700));

  // 시작 버튼 초기 비활성화 (날짜 선택 전)
  document.getElementById("toggle-btn").disabled = true;

  log("system", `🚀 시뮬레이터 v5 초기화 – 기준매장 1개 / 기타 음식점 ${otherRestaurants.length}개 / 라이더 ${riders.length}명`);
  log("system", `⚡ 최대 속도 ${MAX_SPEED_KPH} km/h | 횡단보도·어린이보호구역 정차 | 신호등 대기 | 날씨·시간대·교통 감속 | 언덕 감속`);
  log("system", "📅 달력에서 날짜를 선택한 뒤 ▶ 시작 버튼을 눌러주세요");
  initKitchenDashboard();
}

init();

// ================================================================
// 주방 공정 대시보드 (기존 코드에 비침습적 확장)
// ================================================================

const _kdProcessMap = new Map(); // orderId → "noodle" | "fry" | "wok"
let _kdCollapsed = false;
let _kdLastUpdate = 0;

function getOrderProcessLine(order) {
  if (_kdProcessMap.has(order.id)) return _kdProcessMap.get(order.id);
  if (!order.isReferenceOrder) { _kdProcessMap.set(order.id, null); return null; }
  const r = Math.random();
  let line;
  if (order.menu === "1인 세트") {
    line = r < 0.33 ? "wok" : "noodle"; // 볶음밥 or 짜장/짬뽕
  } else if (order.menu === "2인 세트") {
    line = r < 0.30 ? "fry" : (r < 0.50 ? "wok" : "noodle");
  } else {
    line = r < 0.35 ? "fry" : "noodle"; // 3인/4인: 탕수육 or 면
  }
  _kdProcessMap.set(order.id, line);
  return line;
}

function getOrderStage(order) {
  if (order.status === "delivering") return { label: "배달 중", cls: "stage-delivering" };
  if (order.cookStartSec != null && simSec >= getCookDoneSec(order) && order.pickupSec == null) return { label: "조리완료", cls: "stage-done" };
  if (order.cookStartSec != null && simSec >= order.cookStartSec) return { label: "조리 중", cls: "stage-cooking" };
  if (order.status === "assigned" || order.status === "waiting_reassign") return { label: "대기", cls: "stage-waiting" };
  return { label: "접수", cls: "stage-waiting" };
}

function getOrderRemainSec(order) {
  const cookDone = getCookDoneSec(order);
  if (order.status === "delivering") {
    return Math.max(0, order.deadlineSec - simSec);
  }
  return Math.max(0, cookDone - simSec);
}

function toggleKitchenDashboard() {
  const el = document.getElementById("kitchen-dashboard");
  const btn = document.getElementById("kd-toggle");
  _kdCollapsed = !_kdCollapsed;
  if (_kdCollapsed) {
    el.classList.add("collapsed");
    btn.textContent = "▼";
  } else {
    el.classList.remove("collapsed");
    btn.textContent = "▲";
  }
}

function initKitchenDashboard() {
  // 카드 클릭 이벤트 위임
  document.getElementById("kd-lines").addEventListener("click", function(e) {
    const card = e.target.closest(".kd-card");
    if (!card) return;
    const detail = card.querySelector(".kd-card-detail");
    if (detail) detail.classList.toggle("open");
  });
}

function renderOrderCard(order) {
  const stage = getOrderStage(order);
  const remainSec = getOrderRemainSec(order);
  const remainMin = Math.ceil(remainSec / 60);
  const isRisk = remainSec < 300 && order.status !== "done";
  const isUrgent = remainSec < 120 && order.status !== "done";

  const strategyLabel = order.cookStrategy || "-";
  const multiLabel = order.isMultiStop ? "한집" : "알뜰";
  const cardClass = isUrgent ? "kd-card kd-card-danger" : (isRisk ? "kd-card kd-card-warning" : "kd-card");

  // 세부 정보
  const ft = order.foodWaitSec != null ? fmtMinI(order.foodWaitSec) + "분" : "-";
  const wt = order.riderWaitSec != null ? fmtMinI(order.riderWaitSec) + "분" : "-";
  const assignTime = order.assignedSec != null ? fmtHHMM(order.assignedSec) : "-";
  const riderName = order.assignedRider ? order.assignedRider.name : "-";

  return `<div class="${cardClass}">
    <div class="kd-card-top">
      <span class="kd-card-id">#${order.id}</span>
      <span class="kd-card-stage ${stage.cls}">${stage.label}</span>
      <span class="kd-card-remain">${remainMin}분</span>
    </div>
    <div class="kd-card-tags">
      <span class="kd-tag kd-tag-strategy">${strategyLabel}</span>
      <span class="kd-tag kd-tag-multi">${multiLabel}</span>
    </div>
    <div class="kd-card-detail">
      <div class="kd-detail-row"><span>메뉴</span><span>${order.menu}</span></div>
      <div class="kd-detail-row"><span>음식대기(Ft)</span><span>${ft}</span></div>
      <div class="kd-detail-row"><span>라이더대기(Wt)</span><span>${wt}</span></div>
      <div class="kd-detail-row"><span>배차시각</span><span>${assignTime}</span></div>
      <div class="kd-detail-row"><span>라이더</span><span>${riderName}</span></div>
    </div>
  </div>`;
}

function updateKitchenDashboard() {
  // 기준매장 활성 주문만 대상
  const refActive = activeOrders.filter(o => o.isReferenceOrder);

  // 공정별 분류
  const lines = { noodle: [], fry: [], wok: [] };
  refActive.forEach(o => {
    const line = getOrderProcessLine(o);
    if (line && lines[line]) lines[line].push(o);
  });

  // ── 상단: 상태 요약 ──
  const congestion = currentCongestionLevel();
  const congestionEl = document.getElementById("kd-congestion");
  const congLabels = { normal: "여유", high: "혼잡", severe: "과부하" };
  const congDots = { normal: "kd-dot-normal", high: "kd-dot-high", severe: "kd-dot-severe" };
  congestionEl.innerHTML = `<span class="kd-dot ${congDots[congestion]}"></span> ${congLabels[congestion]}`;

  document.getElementById("kd-active").textContent = refActive.length + "건";

  const riskOrders = refActive.filter(o => (o.deadlineSec - simSec) < 300);
  const riskEl = document.getElementById("kd-risk");
  riskEl.textContent = riskOrders.length + "건";
  riskEl.className = riskOrders.length > 0 ? "kd-stat-value kd-val-danger" : "kd-stat-value";

  // 병목 = 가장 대기가 많은 공정
  const lineCounts = [
    { name: "면", count: lines.noodle.length },
    { name: "튀김", count: lines.fry.length },
    { name: "화구", count: lines.wok.length }
  ];
  const bottleneck = lineCounts.sort((a, b) => b.count - a.count)[0];
  document.getElementById("kd-bottleneck").textContent = bottleneck.count > 0 ? `${bottleneck.name} (${bottleneck.count})` : "-";

  // ── 중단: 공정별 라인 ──
  const PROCESS_CAPACITY = { noodle: 5, fry: 4, wok: 3 }; // 동시 처리 가능 수
  const MAX_CARDS = 3;

  ["noodle", "fry", "wok"].forEach(key => {
    const orders = lines[key];
    const cap = PROCESS_CAPACITY[key];
    const utilPct = Math.min(100, Math.round((orders.length / cap) * 100));

    // 대기 건수
    const waitCount = Math.max(0, orders.length - MAX_CARDS);
    document.getElementById(`kd-${key}-wait`).textContent = `대기 ${waitCount}건`;

    // 게이지
    const gauge = document.getElementById(`kd-${key}-gauge`);
    gauge.style.width = utilPct + "%";
    gauge.className = "kd-gauge-fill" + (utilPct >= 80 ? " gauge-severe" : utilPct >= 50 ? " gauge-high" : "");
    document.getElementById(`kd-${key}-pct`).textContent = utilPct + "%";

    // 카드 (상위 3개만)
    const cardsEl = document.getElementById(`kd-${key}-cards`);
    const topOrders = orders
      .sort((a, b) => getOrderRemainSec(a) - getOrderRemainSec(b))
      .slice(0, MAX_CARDS);
    cardsEl.innerHTML = topOrders.map(o => renderOrderCard(o)).join("");
  });

  // ── 하단: 의사결정별 성과 ──
  updateStrategyKPIs();
}

function updateStrategyKPIs() {
  const strategies = {
    "즉시조리": { riderWait: 0, foodWait: 0, qualityOver: 0, delayed: 0, total: 0 },
    "부분조리": { riderWait: 0, foodWait: 0, qualityOver: 0, delayed: 0, total: 0 },
    "배차후조리": { riderWait: 0, foodWait: 0, qualityOver: 0, delayed: 0, total: 0 }
  };

  completedOrders.forEach(o => {
    if (!o.isReferenceOrder || !o.cookStrategy) return;
    const s = strategies[o.cookStrategy];
    if (!s) return;
    s.total++;
    s.riderWait += o.riderWaitSec || 0;
    s.foodWait += o.foodWaitSec || 0;
    if ((o.foodWaitSec || 0) > 300) s.qualityOver++; // 5분 초과
    if (o.isDelayed) s.delayed++;
  });

  const elMap = { "즉시조리": "s1", "부분조리": "s2", "배차후조리": "s3" };
  for (const [stratName, prefix] of Object.entries(elMap)) {
    const s = strategies[stratName];
    const n = s.total;
    document.getElementById(`kd-${prefix}-rider`).textContent = n > 0 ? fmtMin(s.riderWait / n) + "분" : "-";
    document.getElementById(`kd-${prefix}-food`).textContent = n > 0 ? fmtMin(s.foodWait / n) + "분" : "-";
    document.getElementById(`kd-${prefix}-quality`).textContent = n > 0 ? Math.round((s.qualityOver / n) * 100) + "%" : "-";
    document.getElementById(`kd-${prefix}-delay`).textContent = n > 0 ? Math.round((s.delayed / n) * 100) + "%" : "-";
  }
}


// ================================================================
// 통합 탭형 UI + Q-learning/Q-table + 메타버스 관제 확장 v5
// 핵심 수정: 하나의 공통 시나리오 모델을 Q-learning 학습·평가·라이브 시뮬레이터 정책에 모두 연결
// ================================================================
(function(){
  const RL_ACTIONS = ["즉시조리", "배차후조리", "부분조리"];
  const RL_ALPHA = 0.10;
  const MIN_ACTION_VISITS = 3;
  let rlQ = {};
  let rlN = {};
  let rlRewardHistory = [];
  let rlEvalHistory = [];
  let rlLastEval = null;
  let rlUpdateCount = 0;
  let rlLastState = null;
  let rlLastAction = null;
  let rlLastReward = null;

  function rlStateKeys(){
    const keys=[];
    for(let r=1;r<=6;r++)for(let c=1;c<=5;c++)for(let o=1;o<=4;o++)for(let p=1;p<=3;p++)keys.push(`${r}-${c}-${o}-${p}`);
    return keys;
  }
  function rlEnsure(k){
    if(!rlQ[k]) rlQ[k]=[0,0,0];
    if(!rlN[k]) rlN[k]=[0,0,0];
  }
  function rlInit(){ rlStateKeys().forEach(rlEnsure); }
  function rlLoad(){
    try{ rlQ = JSON.parse(localStorage.getItem('integrated_rl_q_pickup_v2')||'{}'); }catch{ rlQ={}; }
    try{ rlN = JSON.parse(localStorage.getItem('integrated_rl_n_pickup_v2')||'{}'); }catch{ rlN={}; }
    try{ rlRewardHistory = JSON.parse(localStorage.getItem('integrated_rl_rewards_pickup_v2')||'[]'); }catch{ rlRewardHistory=[]; }
    try{ rlEvalHistory = JSON.parse(localStorage.getItem('integrated_rl_eval_history_pickup_v2')||'[]'); }catch{ rlEvalHistory=[]; }
    try{ rlLastEval = JSON.parse(localStorage.getItem('integrated_rl_last_eval_pickup_v2')||'null'); }catch{ rlLastEval=null; }
    rlUpdateCount = Number(localStorage.getItem('integrated_rl_updates_pickup_v2')||0);
    rlInit();
  }
  function rlSave(){
    localStorage.setItem('integrated_rl_q_pickup_v2',JSON.stringify(rlQ));
    localStorage.setItem('integrated_rl_n_pickup_v2',JSON.stringify(rlN));
    localStorage.setItem('integrated_rl_rewards_pickup_v2',JSON.stringify(rlRewardHistory.slice(-600)));
    localStorage.setItem('integrated_rl_eval_history_pickup_v2',JSON.stringify(rlEvalHistory.slice(-250)));
    localStorage.setItem('integrated_rl_last_eval_pickup_v2',JSON.stringify(rlLastEval));
    localStorage.setItem('integrated_rl_updates_pickup_v2',String(rlUpdateCount));
  }
  function stateKeyFromTuple(st){ return `${st.Rt}-${st.Ct}-${st.Ot}-${st.Pt}`; }
  function actionIndex(name){ if(name==='배차후조리') return 1; if(name==='부분조리') return 2; return 0; }
  function bestAction(k){ rlEnsure(k); const arr=rlQ[k]; return arr.indexOf(Math.max(...arr)); }

  function scenarioFromState(st, random){
    // 보고서 상태 4변수만으로 시나리오를 생성한다.
    // ETA는 상태에는 포함하지 않고 R_t/P_t/O_t로부터 환경 변수로 추정한다.
    const sample = (min, max) => min + (max - min) * random();
    const etaBase = st.Rt<=2 ? sample(9,16) : st.Rt<=4 ? sample(5,10) : sample(2.5,6);
    const eta = etaBase + (st.Pt>1 ? sample(0.5,2.0) : 0) + (st.Ot>=3 ? sample(0.3,1.2) : 0);
    const cookBase=[4.8,6.7,8.8,11.2,14.2][st.Ct-1];
    const cook = Math.max(3.5,cookBase + sample(-0.8,1.0) + (st.Ot>=3?sample(0.8,2.0):0));
    const promise = random() < 0.25 ? PROMISE_TIME_BAD_SEC / 60 : PROMISE_TIME_NORMAL_SEC / 60;
    const travel = sample(7,14);
    const menu = Object.values(MENU_CONFIG).reduce((closest, candidate) =>
      Math.abs(candidate.meanCook - cook * 60) < Math.abs(closest.meanCook - cook * 60) ? candidate : closest);
    return {st, eta, cook, promise, travel, ...splitCookTime(cook, menu),
      actualEta: eta * sample(0.8, 1.2)};
  }
  function weightedPick(items, random){
    const total=items.reduce((s,x)=>s+x[1],0);
    let r=random()*total;
    for(const [v,w] of items){ if((r-=w)<=0) return v; }
    return items[items.length-1][0];
  }
  function randomUnifiedScenario(random = Math.random){
    // 보고서 상태공간 360개 기준: Rt(1~6), Ct(1~5), Ot(1~4), Pt(1~3)
    const Pt = weightedPick([[1,0.46],[2,0.24],[3,0.30]], random);
    const Ct = weightedPick([[1,0.16],[2,0.28],[3,0.25],[4,0.20],[5,0.11]], random);
    const Ot = Pt===1
      ? weightedPick([[1,0.52],[2,0.33],[3,0.12],[4,0.03]], random)
      : weightedPick([[1,0.10],[2,0.28],[3,0.40],[4,0.22]], random);
    const Rt = Pt===1
      ? weightedPick([[1,0.04],[2,0.10],[3,0.24],[4,0.33],[5,0.22],[6,0.07]], random)
      : weightedPick([[1,0.10],[2,0.21],[3,0.30],[4,0.24],[5,0.12],[6,0.03]], random);
    return scenarioFromState({Rt,Ct,Ot,Pt}, random);
  }
  function scenarioFromLive(order, restaurant, etaSec){
    const st = order.stateTuple || getStateTuple(order, etaSec);
    const eta = etaSec / 60;
    const cook = order.cookTimeSec / 60;
    const promise = (order.deadlineSec - simSec) / 60;
    const travel = calcTravelSec(restaurant.latlng, distMeters(restaurant.latlng, order.customerLatlng), 28) / 60;
    return {st, eta, cook, promise, travel, ...splitCookTime(cook, order.menuCfg)};
  }
  function outcome(sc,a){
    const eta = sc.actualEta ?? sc.eta;
    const { done } = makeCookPlan(RL_ACTIONS[a], sc.eta * 60, sc.cook * 60, sc.partial * 60, sc.finish * 60);
    const cookDone = done / 60;
    const pickup = Math.max(cookDone, eta);
    const food = Math.max(0, pickup - cookDone);      // F_t
    const rider = Math.max(0, cookDone - eta);        // W_t
    const lead = pickup + sc.travel;
    const delay = Math.max(0, lead - sc.promise);        // D_t
    const cost = 3*food + 2*rider + 5*delay;
    const reward = -cost;
    return {reward,cost,food,rider,delay,lead,pickup,cookDone};
  }
  function updateRL(st, action, reward){
    if(!st) return;
    const k=stateKeyFromTuple(st); rlEnsure(k);
    const a=typeof action==='number'?action:actionIndex(action);
    const old=rlQ[k][a];
    // 조리전략은 주문당 한 번 선택하며 배달 완료 보상으로 해당 주문이 종료된다.
    rlQ[k][a] = old + RL_ALPHA*(reward - old);
    rlN[k][a]++;
    rlUpdateCount++;
    rlLastState=k; rlLastAction=a; rlLastReward=reward;
    const recent = rlRewardHistory.slice(-19).map(d=>d.y);
    const avg = (recent.reduce((s,x)=>s+x,0)+reward)/(recent.length+1);
    rlRewardHistory.push({x:rlUpdateCount,y:reward,avg});
    if(rlRewardHistory.length>600) rlRewardHistory=rlRewardHistory.slice(-600);
  }
  function hasActionCoverage(key) {
    return rlN[key].every(count => count >= MIN_ACTION_VISITS);
  }
  function chooseByQ(sc){
    const key = stateKeyFromTuple(sc.st);
    rlEnsure(key);
    const fallback = heuristicAction(sc);
    if (!hasActionCoverage(key)) return fallback;
    const choice = bestAction(key);
    const forecast = { ...sc, actualEta: sc.eta };
    return outcome(forecast, choice).cost <= outcome(forecast, fallback).cost ? choice : fallback;
  }
  function heuristicAction(sc){
    if(sc.eta > sc.cook + 1) return 1;
    if(sc.eta > sc.partial + 0.5) return 2;
    return 0;                                    // 그 외 즉시조리
  }
  function trainOne(sc, epsilon=0.25){
    const k=stateKeyFromTuple(sc.st); rlEnsure(k);
    const underSampled = rlN[k].indexOf(Math.min(...rlN[k]));
    const a = !hasActionCoverage(k) ? underSampled : (Math.random()<epsilon ? randInt(0,2) : bestAction(k));
    const out=outcome(sc,a);
    updateRL(sc.st,a,out.reward);
  }
  function evaluatePolicy(sampleN=1000){
    const sum = Object.fromEntries(["rule", "policy", "fallback"].map(key =>
      [key, {reward:0,cost:0,food:0,rider:0,delay:0,lead:0}]));
    let covered = 0;
    let seed = 39529;
    const random = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for(let i=0;i<sampleN;i++){
      const sc=randomUnifiedScenario(random);
      const outcomes = { rule: outcome(sc, 0), policy: outcome(sc, chooseByQ(sc)), fallback: outcome(sc, heuristicAction(sc)) };
      if (hasActionCoverage(stateKeyFromTuple(sc.st))) covered++;
      Object.keys(outcomes).forEach(key => {
        Object.keys(sum[key]).forEach(metric => { sum[key][metric] += outcomes[key][metric]; });
      });
    }
    Object.values(sum).forEach(totals => {
      Object.keys(totals).forEach(metric => { totals[metric] /= sampleN; });
    });
    const imp=(base,val)=> base<=0 ? 0 : (base-val)/base*100;
    rlLastEval={
      n:sampleN, rule:sum.rule, policy:sum.policy, fallback:sum.fallback,
      foodImprove:imp(sum.rule.food,sum.policy.food),
      riderImprove:imp(sum.rule.rider,sum.policy.rider),
      delayImprove:imp(sum.rule.delay,sum.policy.delay),
      costImprove:imp(sum.rule.cost,sum.policy.cost),
      fallbackImprove:imp(sum.fallback.cost,sum.policy.cost),
      coverage:100 * covered / sampleN,
      at:Date.now(), updates:rlUpdateCount
    };
    rlEvalHistory.push({x:rlUpdateCount,y:rlLastEval.policy.reward,rule:rlLastEval.rule.reward,costImprove:rlLastEval.costImprove});
    if(rlEvalHistory.length>250) rlEvalHistory=rlEvalHistory.slice(-250);
    rlSave();
    return rlLastEval;
  }
  window.rlRunUnifiedBatch=function(n=500){
    n=Math.max(1,Number(n)||500);
    for(let i=0;i<n;i++){
      const eps=Math.max(0.05, 0.25 / (1 + rlUpdateCount / 5000));
      trainOne(randomUnifiedScenario(),eps);
    }
    evaluatePolicy();
    rlRenderAll();
    if(typeof log==='function') {
      const imp = Number(rlLastEval.fallbackImprove).toFixed(1);
      log('system',`🧠 가상 주문 ${n}건 학습+평가 완료 / 운영 규칙 대비 비용 개선 ${imp}%`);
    }
  };
  window.rlCheckIntegration=function(){
    const activeRef = (typeof activeOrders!=='undefined') ? activeOrders.filter(o=>o.isReferenceOrder) : [];
    const o = activeRef[0] || null;
    const state = o && o.stateTuple ? stateKeyFromTuple(o.stateTuple) : '-';
    const action = o && o.cookStrategy ? o.cookStrategy : '-';
    const hasQ = state!=='-' && !!rlQ[state];
    const msg = `통합점검: activeRef=${activeRef.length}, state=${state}, action=${action}, qtable연결=${hasQ}`;
    if(typeof log==='function') log('system',msg);
    return {activeRef:activeRef.length,state,action,hasQ,updates:rlUpdateCount,lastEval:rlLastEval};
  };
  window.rlResetTable=function(){
    ['integrated_rl_q_pickup_v2','integrated_rl_n_pickup_v2','integrated_rl_rewards_pickup_v2','integrated_rl_eval_history_pickup_v2','integrated_rl_last_eval_pickup_v2','integrated_rl_updates_pickup_v2'].forEach(k=>localStorage.removeItem(k));
    rlQ={};rlN={};rlRewardHistory=[];rlEvalHistory=[];rlLastEval=null;rlUpdateCount=0;rlLastState=null;rlLastAction=null;rlLastReward=null;rlInit();rlRenderAll();
    if(typeof log==='function') log('system','🧠 Q-table 초기화 완료');
  };
  window.rlChooseActionForOrder=function(order, restaurant, etaSec){
    const sc=scenarioFromLive(order,restaurant,etaSec);
    const k=stateKeyFromTuple(sc.st); rlEnsure(k);
    const a = chooseByQ(sc);
    rlLastState=k; rlLastAction=a;
    return RL_ACTIONS[a];
  };

  // 실제 지도 시뮬레이터의 조리전략 선택을 Q-table과 연결
  const originalDecide = (typeof decideCookStrategy==='function') ? decideCookStrategy : null;
  window.decideCookStrategy=function(order, restaurant, riderDistM, etaSec){
    if(order && order.isReferenceOrder){
      return window.rlChooseActionForOrder(order, restaurant, etaSec ?? riderDistM / (28 * 1000 / 3600));
    }
    return originalDecide ? originalDecide(order,restaurant,riderDistM) : '즉시조리';
  };
  try{ decideCookStrategy = window.decideCookStrategy; }catch(e){}

  // 실제 완료 주문도 같은 Q-table에 반영
  const oldFinalize = window.finalizeCompletedOrder || (typeof finalizeCompletedOrder==='function'?finalizeCompletedOrder:null);
  if(oldFinalize){
    window.finalizeCompletedOrder = function(order){
      oldFinalize(order);
      try{
        if(order && order.isReferenceOrder && order.cookStrategy && order.rewardRt!=null){
          const st = order.stateTuple || getStateTuple(order);
          updateRL(st, actionIndex(order.cookStrategy), Number(order.rewardRt));
          rlSave();
          rlRenderAll();
        }
      }catch(e){ console.warn('RL update skipped',e); }
    };
    try{ finalizeCompletedOrder = window.finalizeCompletedOrder; }catch(e){}
  }

  function setActiveTab(name){
    document.querySelectorAll('.ops-tab-btn').forEach(b=>b.classList.toggle('active',b.dataset.tab===name));
    document.querySelectorAll('.ops-tab-panel').forEach(p=>p.classList.toggle('active',p.id===`tab-${name}`));
  }
  function movePanels(){
    const kitchen=document.getElementById('kitchen-dashboard');
    const km=document.getElementById('kitchen-tab-mount');
    if(kitchen&&km&&!km.contains(kitchen)) km.appendChild(kitchen);
    const riderPanel=[...document.querySelectorAll('#sidebar .panel')].find(p=>p.querySelector('#rider-status-list'));
    const rm=document.getElementById('rider-tab-mount');
    if(riderPanel&&rm&&!rm.contains(riderPanel)) rm.appendChild(riderPanel);
    const logPanel=[...document.querySelectorAll('#sidebar .panel')].find(p=>p.querySelector('#log-box'));
    const lm=document.getElementById('log-tab-mount');
    if(logPanel&&lm&&!lm.contains(logPanel)) lm.appendChild(logPanel);
  }
  function getCurrentReferenceOrder(){
    const refs=activeOrders.filter(o=>o.isReferenceOrder);
    if(refs.length) return refs.sort((a,b)=>a.createdSec-b.createdSec)[0];
    return completedOrders.filter(o=>o.isReferenceOrder).slice(-1)[0] || null;
  }
  function strategyCounts(){
    const out={"즉시조리":{n:0,food:0,rider:0,delay:0,reward:0},"배차후조리":{n:0,food:0,rider:0,delay:0,reward:0},"부분조리":{n:0,food:0,rider:0,delay:0,reward:0}};
    completedOrders.forEach(o=>{
      if(!o.isReferenceOrder || !o.cookStrategy || !out[o.cookStrategy]) return;
      const s=out[o.cookStrategy]; s.n++;
      s.food+=(o.foodWaitSec||0)/60; s.rider+=(o.riderWaitSec||0)/60; s.delay+=(o.customerDelaySec||0)/60; s.reward+=(o.rewardRt||0);
    });
    return out;
  }
  function renderStrategyAnalysis(){
    const body=document.getElementById('strategy-analysis-body'); if(!body) return;
    const s=strategyCounts();
    body.innerHTML=Object.entries(s).map(([name,v])=>{
      const n=v.n||1;
      const food=v.n?(v.food/n).toFixed(1):'-';
      const rider=v.n?(v.rider/n).toFixed(1):'-';
      const delay=v.n?(v.delay/n).toFixed(1):'-';
      const reward=v.n?(v.reward/n).toFixed(2):'-';
      let msg='데이터 부족';
      if(v.n){ msg = Number(food)>4?'음식 방치 큼':Number(rider)>4?'라이더 대기 큼':Number(delay)>3?'고객 지연 큼':'비교적 안정'; }
      return `<tr><td>${name}</td><td>${v.n}</td><td>${food}</td><td>${rider}</td><td>${delay}</td><td>${reward}</td><td>${msg}</td></tr>`;
    }).join('');
    const refN=refCompletedCount||0;
    const f=refN?(refTotalFoodWaitSec/refN/60).toFixed(1):'-';
    const r=refN?(refTotalRiderWaitSec/refN/60).toFixed(1):'-';
    const rew=refN?(refTotalReward/refN).toFixed(2):'-';
    setTextSafe('ana-ref-completed',refN+'건'); setTextSafe('ana-food-wait',f+'분'); setTextSafe('ana-rider-wait',r+'분'); setTextSafe('ana-reward',rew);
  }
  function setTextSafe(id,v){ const el=document.getElementById(id); if(el) el.textContent=v; }
  function rlRenderAll(){
    const o=getCurrentReferenceOrder();
    let st=o?(o.stateTuple||getStateTuple(o)):null;
    const k=st?stateKeyFromTuple(st):rlLastState;
    if(k) rlEnsure(k);
    const arr=k?rlQ[k]:[0,0,0];
    const b=arr.indexOf(Math.max(...arr));
    setTextSafe('rl-current-state',k?`(${k.replaceAll('-',',')})`:'-');
    setTextSafe('rl-current-action',o?.cookStrategy || (k && hasActionCoverage(k) ? RL_ACTIONS[b] : '-'));
    setTextSafe('rl-last-reward',rlLastReward!=null?Number(rlLastReward).toFixed(2):'-');
    setTextSafe('rl-score-reward',rlLastReward!=null?Math.max(0,100+Number(rlLastReward)).toFixed(1):'-');
    setTextSafe('rl-update-count',rlUpdateCount+'회');
    setTextSafe('rl-eval-summary',rlLastEval?('운영 규칙 대비 '+Number(rlLastEval.fallbackImprove).toFixed(1)+'%'):'-');
    setTextSafe('rl-q0',arr[0].toFixed(2)); setTextSafe('rl-q1',arr[1].toFixed(2)); setTextSafe('rl-q2',arr[2].toFixed(2));
    document.querySelectorAll('.qvalue-card').forEach((el,i)=>el.classList.toggle('best',i===b));
    const body=document.getElementById('rl-qtable-body');
    if(body){
      const rows=rlStateKeys().map(key=>{rlEnsure(key); return {key,q:rlQ[key],n:rlN[key],vis:rlN[key].reduce((a,b)=>a+b,0),best:bestAction(key)}})
        .sort((a,b)=>b.vis-a.vis || a.key.localeCompare(b.key)).slice(0,180);
      body.innerHTML=rows.map(r=>`<tr><td>(${r.key.replaceAll('-',',')})</td><td>${r.q[0].toFixed(2)} (${r.n[0]})</td><td>${r.q[1].toFixed(2)} (${r.n[1]})</td><td>${r.q[2].toFixed(2)} (${r.n[2]})</td><td><span class="rl-action-badge rl-a${r.best}">${RL_ACTIONS[r.best]}</span></td><td>${r.vis}</td></tr>`).join('');
    }
    renderRLEvaluation(); drawRLChart(); renderStrategyAnalysis(); updateAIReport(); updateMetaverse();
  }
  function renderRLEvaluation(){
    if(!rlLastEval) { ['rl-rule-reward','rl-policy-reward','rl-food-improve','rl-rider-improve','rl-delay-improve','rl-cost-improve','rl-fallback-improve','rl-coverage'].forEach(id=>setTextSafe(id,'-')); return; }
    const pct=x=>(x>=0?'+':'')+Number(x).toFixed(1)+'%';
    setTextSafe('rl-rule-reward',Number(rlLastEval.rule.reward).toFixed(2));
    setTextSafe('rl-policy-reward',Number(rlLastEval.policy.reward).toFixed(2));
    setTextSafe('rl-food-improve',pct(rlLastEval.foodImprove));
    setTextSafe('rl-rider-improve',pct(rlLastEval.riderImprove));
    setTextSafe('rl-delay-improve',pct(rlLastEval.delayImprove));
    setTextSafe('rl-cost-improve',pct(rlLastEval.costImprove));
    setTextSafe('rl-fallback-improve',pct(rlLastEval.fallbackImprove));
    setTextSafe('rl-coverage',rlLastEval.coverage.toFixed(1)+'%');
  }
  function drawRLChart(){
    const c=document.getElementById('rl-reward-chart'); if(!c) return;
    const ctx=c.getContext('2d'), w=c.clientWidth, h=c.height; c.width=w; ctx.clearRect(0,0,w,h);
    const data=rlRewardHistory.slice(-160);
    if(!data.length){ctx.fillStyle='#94a3b8';ctx.font='12px Arial';ctx.fillText('학습 데이터 없음',18,32);return;}
    const vals=data.flatMap(d=>[d.y,d.avg]); let min=Math.min(...vals), max=Math.max(...vals); if(min===max){min-=1;max+=1}
    const L=42,R=12,T=18,B=24,CW=w-L-R,CH=h-T-B;
    ctx.strokeStyle='rgba(148,163,184,.22)'; for(let i=0;i<=4;i++){const y=T+CH*i/4;ctx.beginPath();ctx.moveTo(L,y);ctx.lineTo(L+CW,y);ctx.stroke();}
    function draw(key,color,label,off){ctx.strokeStyle=color;ctx.lineWidth=key==='avg'?3:1.4;ctx.beginPath();data.forEach((d,i)=>{const x=L+(data.length===1?0:i/(data.length-1)*CW), y=T+(max-d[key])/(max-min)*CH;if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);});ctx.stroke();ctx.fillStyle=color;ctx.font='10px Arial';ctx.fillText(label,L+off,12)}
    draw('y','#64748b','개별 보상',0); draw('avg','#60a5fa','20회 평균',75);
  }
  function updateAIReport(){
    const o=getCurrentReferenceOrder();
    const p=document.getElementById('ai-manager-report'); const rec=document.getElementById('ai-recommendations');
    if(!p||!rec) return;
    const avail=riders.filter(r=>!r.orders.length).length;
    const activeRef=activeOrders.filter(o=>o.isReferenceOrder).length;
    const bottleneck=document.getElementById('kd-bottleneck')?.textContent || '-';
    let state='-'; let action='-'; let qtext='';
    if(o){ const st=o.stateTuple||getStateTuple(o); const k=stateKeyFromTuple(st); rlEnsure(k); const b=bestAction(k); state=`(${k.replaceAll('-',',')})`; action=RL_ACTIONS[b]; qtext=`Q=[${rlQ[k].map(x=>x.toFixed(1)).join(', ')}]`; }
    p.innerHTML=`현재 기준매장 진행 주문은 <b>${activeRef}건</b>, 가용 라이더는 <b>${avail}명</b>, 병목 공정은 <b>${bottleneck}</b>입니다. 강화학습 상태는 <b>${state}</b>이며, 현재 Q-table 기준 추천 전략은 <b>${action}</b>입니다. ${qtext}`;
    rec.innerHTML=`<div class="ai-rec"><b>위험 분석</b><span>${activeRef>=5?'주문 누적으로 주방 혼잡 위험이 큽니다.':'현재 주문 부하는 관리 가능한 수준입니다.'}</span></div><div class="ai-rec"><b>조리 전략</b><span>${action==='배차후조리'?'라이더 도착시점에 맞춰 조리 시작을 늦추는 전략이 유리합니다.':action==='부분조리'?'사전 조리 후 마무리를 픽업시점에 맞추는 전략이 유리합니다.':'즉시 조리로 고객 지연을 줄이는 전략이 유리합니다.'}</span></div><div class="ai-rec"><b>운영 제안</b><span>강화학습 탭에서 Q-table 방문 수를 확보한 뒤, 지도 시뮬레이터를 실행하면 같은 정책이 실제 주문 전략으로 사용됩니다.</span></div>`;
  }
  function updateMetaverse(){
    const refs=activeOrders.filter(o=>o.isReferenceOrder);
    const o=refs[0]||completedOrders.filter(x=>x.isReferenceOrder).slice(-1)[0];
    const avail=riders.filter(r=>!r.orders.length).length;
    const strategy=o?.cookStrategy || (rlLastAction!=null?RL_ACTIONS[rlLastAction]:'-');
    setTextSafe('meta-active-orders',activeOrders.length+'건'); setTextSafe('meta-ref-orders',refs.length+'건'); setTextSafe('meta-rider-count',avail+'명'); setTextSafe('meta-current-strategy',strategy);
    const risk = refs.length>=6 || (typeof currentCongestionLevel==='function' && currentCongestionLevel()==='severe');
    setTextSafe('meta-risk-text',risk?'혼잡 위험':'정상');
    const orb=document.getElementById('meta-order-orb'); if(orb&&o){orb.textContent='#'+o.id; orb.className='meta-order-orb '+(o.status==='delivering'||o.status==='done'?'done':risk?'warn':'');}
    const beam=document.getElementById('meta-risk-beam'); if(beam) beam.classList.toggle('active',risk);
    const stations={noodle:document.querySelector('.meta-noodle'),wok:document.querySelector('.meta-wok'),fry:document.querySelector('.meta-fry'),pack:document.querySelector('.meta-pack')};
    Object.values(stations).forEach(el=>{if(el) el.className=el.className.replace(/\s+(busy|warn|sync)/g,'')});
    const line=o?getOrderProcessLine(o):null;
    if(line==='noodle') stations.noodle?.classList.add('busy');
    if(line==='wok') stations.wok?.classList.add('busy');
    if(line==='fry') stations.fry?.classList.add('busy');
    if(o?.status==='delivering') stations.pack?.classList.add('sync'); else if(o?.cookDoneSec!=null) stations.pack?.classList.add('warn');
    setTextSafe('meta-noodle-state',line==='noodle'?'조리중':'대기'); setTextSafe('meta-wok-state',line==='wok'?'조리중':'대기'); setTextSafe('meta-fry-state',line==='fry'?'조리중':'대기'); setTextSafe('meta-pack-state',o?.status==='delivering'?'픽업완료':o?.cookDoneSec?'픽업대기':'대기');
    const t=(Date.now()/1000)%10/10;
    const r1=document.getElementById('meta-rider-a'), r2=document.getElementById('meta-rider-b');
    if(r1){r1.style.left=(25+t*48)+'%'; r1.style.top=(62-t*30)+'%';}
    if(r2){r2.style.left=(70-t*30)+'%'; r2.style.top=(30+t*35)+'%';}
  }
  window.rlRenderAll=rlRenderAll;
  window.rlEvaluatePolicy=evaluatePolicy;

  if (window.parent !== window) {
    // file:// documents have an opaque origin. Only accept commands from our parent.
    const parentOrigin = location.protocol === "file:" ? "*" : location.origin;
    window.addEventListener("message", event => {
      if (event.source !== window.parent ||
          event.origin !== (parentOrigin === "*" ? "null" : parentOrigin) ||
          event.data?.type !== "delivery-simulator:request") return;

      const command = event.data.command;
      if (command === "resize") map.invalidateSize({ pan: false });
      if (command === "reference-order" && simRunningInternal) spawnOrder(true);
      if (command === "start" || (command === "toggle" && !simRunningInternal)) {
        if (!simDayKey) selectDate("2026-03-05");
        startSim();
      } else if (command === "pause" || command === "toggle") {
        pauseSim();
      }

      const orders = activeOrders.filter(order => order.isReferenceOrder).map(order => ({
        id: order.id,
        menu: order.menu,
        strategy: order.cookStrategy,
        riderName: order.assignedRider?.name,
        line: getOrderProcessLine(order),
        stage: order.status === "delivering" ? "stage-delivering" : getOrderStage(order).cls,
        status: order.status,
        deadlineSec: order.deadlineSec,
        deadline: formatTime(order.deadlineSec)
      }));
      const current = getCurrentReferenceOrder();
      const stateKey = current ? stateKeyFromTuple(current.stateTuple || getStateTuple(current)) : null;
      const values = stateKey && rlQ[stateKey] ? [...rlQ[stateKey]] : null;
      window.parent.postMessage({
        type: "delivery-simulator:state",
        clock: formatTime(simSec),
        running: simRunningInternal,
        weather: WEATHER_LABELS[currentWeather],
        period: timePeriodLabel(),
        activeCount: activeOrders.length,
        completed: refCompletedCount,
        delayed: refDelayedCount,
        available: riders.filter(rider => !rider.orders.length).length,
        riders: riders.map(rider => ({
          id: rider.id,
          name: rider.name,
          motion: rider.status,
          targetOrderIds: rider.targetOrderIds,
          assignedOrders: rider.orders.map(order => ({ id: order.id, menu: order.menu, pickedUp: order.pickupSec != null })),
          status: STATE_LABEL[rider.status] || rider.status,
          orders: rider.orders.length,
          speed: Math.round(rider.currentSpeedKph),
          latlng: rider.latlng
        })),
        orders,
        simSec,
        strategy: current?.cookStrategy,
        currentOrder: current?.id,
        values,
        visits: values ? rlN[stateKey]?.reduce((total, count) => total + count, 0) : 0
      }, parentOrigin);
    });
  }

  document.addEventListener('DOMContentLoaded',()=>{
    rlLoad(); movePanels();
    document.querySelectorAll('.ops-tab-btn').forEach(btn=>btn.addEventListener('click',()=>setActiveTab(btn.dataset.tab)));
    setActiveTab('metaverse');
    rlRenderAll();
    setInterval(()=>{updateMetaverse();updateAIReport();renderStrategyAnalysis();},1200);
  });
})();
