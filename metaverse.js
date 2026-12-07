const simulatorFrame = qs("#realMapFrame");
const simulatorOrigin = location.protocol === "file:" ? "*" : location.origin;

function requestSimulator(command = "state") {
  simulatorFrame.contentWindow.postMessage({ type: "delivery-simulator:request", command }, simulatorOrigin);
}

function switchIntegratedTab(name) {
  document.querySelectorAll(".integrated-page").forEach(page => {
    page.classList.toggle("active", page.id === "tab-" + name);
  });
  document.querySelectorAll(".integrated-tab-btn[data-tab]").forEach(button => {
    button.classList.toggle("active", button.dataset.tab === name);
  });
  const scene = qs("a-scene");
  if (scene.hasLoaded) {
    if (name === "metaverse") {
      qs("#tab-metaverse").scrollTop = 0;
      scene.play();
      requestAnimationFrame(() => scene.resize());
    } else scene.pause();
  }
  requestAnimationFrame(() => requestSimulator(name === "map" ? "resize" : "state"));
}

const stations = [
  { key: "noodle", name: "면", gauge: "kbn", capacity: 5, x: -14.8 },
  { key: "wok", name: "화구", gauge: "kbw", capacity: 3, x: -11.5 },
  { key: "fry", name: "튀김", gauge: "kbf", capacity: 4, x: -8.2 }
];
const strategies = ["즉시조리", "배차후조리", "부분조리"];
const orderLabels = {
  pending: "배차 대기",
  waiting_reassign: "재배차 대기",
  assigned: "픽업 이동",
  waiting_at_store: "매장 대기",
  delivering: "배달 중"
};

const orderStages = {
  "stage-waiting": { label: "접수·대기", short: "QUEUE", color: "#93c5fd" },
  "stage-cooking": { label: "조리 중", short: "COOK", color: "#fbbf24" },
  "stage-done": { label: "픽업 대기", short: "READY", color: "#34d399" },
  "stage-delivering": { label: "픽업 완료", short: "ON ROAD", color: "#a78bfa" }
};
const riderPhases = {
  to_pickup: { label: "픽업 이동", short: "PICKUP", color: "#fbbf24" },
  waiting_at_store: { label: "매장 대기", short: "AT STORE", color: "#34d399" },
  delivering: { label: "배달 중", short: "DELIVERY", color: "#a78bfa" }
};

function renderActiveOrders(orders, riders) {
  const list = qs("#activeOrderList");
  if (!orders.length) {
    list.textContent = "진행 중인 기준매장 주문이 없습니다.";
    return;
  }
  list.replaceChildren(...orders.map(order => {
    const article = document.createElement("article");
    article.className = "active-order";
    const name = document.createElement("strong");
    name.textContent = `#${order.id} · ${order.menu}`;
    const stage = document.createElement("span");
    stage.className = "order-stage";
    stage.style.setProperty("--stage-color", orderStages[order.stage].color);
    const rider = riders.find(candidate => candidate.name === order.riderName);
    const isTarget = rider?.targetOrderIds.includes(order.id);
    if (order.stage === "stage-delivering") {
      stage.textContent = rider?.motion === "delivering" && isTarget ? "배달 중" : "픽업 완료 · 배달 순서 대기";
    } else {
      stage.textContent = orderStages[order.stage].label;
    }
    const detail = document.createElement("small");
    detail.textContent = [order.riderName || "담당 라이더 배정 전", order.strategy, `약속 ${order.deadline}`].filter(Boolean).join(" · ");
    article.append(name, stage, detail);
    return article;
  }));
}

function makeBriefing(state, counts, risky) {
  const summary = `기준매장 ${state.orders.length}건 진행 중입니다. 접수·대기 ${counts["stage-waiting"]}건, 조리 ${counts["stage-cooking"]}건, 픽업 대기 ${counts["stage-done"]}건, 픽업 완료 ${counts["stage-delivering"]}건입니다.`;
  const service = state.riders.filter(rider => rider.motion === "delivering").length;
  const pickup = state.riders.filter(rider => ["to_pickup", "waiting_at_store"].includes(rider.motion)).length;
  const staffing = `라이더는 배정 가능 ${state.available}명, 픽업·매장 대기 ${pickup}명, 배달 ${service}명입니다.`;
  const first = risky[0];
  let next;
  if (!state.running) next = "시뮬레이션이 정지되어 있습니다.";
  else if (first) next = `#${first.id} ${first.menu} 우선 확인. 약속 시각은 ${first.deadline}이며 ${first.riderName || "담당 라이더 배정 전"}입니다.`;
  else if (!state.orders.length) next = "새 기준매장 주문을 기다리고 있습니다.";
  else if (state.available === 0) next = "가용 라이더가 없어 새 주문의 배차 대기를 확인하세요.";
  else next = "약속 시각이 5분 이내인 기준매장 주문이 없습니다.";
  return [summary, staffing, next].join("\n");
}

function renderSimulator(state) {
  const counts = { "stage-waiting": 0, "stage-cooking": 0, "stage-done": 0, "stage-delivering": 0 };
  state.orders.forEach(order => counts[order.stage]++);
  const delayRate = state.completed ? Math.round(100 * state.delayed / state.completed) : 0;
  const kitchenOrders = state.orders.filter(order => ["stage-cooking", "stage-waiting"].includes(order.stage));
  const capacity = stations.reduce((total, station) => total + station.capacity, 0);
  const load = Math.min(100, Math.round(100 * kitchenOrders.length / capacity));
  const action = strategies.indexOf(state.strategy);
  const strategy = strategies[action] || "전략 결정 대기";
  const reason = action < 0 ? "기준매장 주문에 조리전략이 적용되면 표시됩니다." : `주문 #${state.currentOrder}에 적용된 조리전략입니다.`;
  const risky = state.orders.filter(order => order.deadlineSec - state.simSec < 300)
    .sort((a, b) => a.deadlineSec - b.deadlineSec);
  const bottleneck = stations.map(station => ({
    name: station.name,
    count: kitchenOrders.filter(order => order.line === station.key).length
  })).sort((a, b) => b.count - a.count)[0];

  renderActiveOrders(state.orders, state.riders);
  const fields = {
    syncStatus: `${state.running ? "동기화 중" : "정지"} · ${state.clock} · ${state.weather} · 라이더 ${state.riders.length}명 · 기준매장 ${state.orders.length}건`,
    clock: state.clock, weather: state.weather, period: state.period,
    sceneOrders: state.orders.length ? `기준매장 진행 ${state.orders.length}건` : (state.running ? "기준매장 주문 대기 중" : "통합 시작을 누르면 주문이 생성됩니다"),
    sceneToggle: state.running ? "일시정지" : "시작",
    mDemand: state.activeCount, mLoad: load, mRider: state.available,
    riderTotal: " / " + state.riders.length, mDelay: delayRate,
    sumTime: state.clock, sumLoad: load + "%", sumRider: state.available + "명", sumDelay: delayRate + "%",
    stOrder: counts["stage-waiting"] + "건", stCook: counts["stage-cooking"] + "건",
    stWait: counts["stage-done"] + "건", stDel: counts["stage-delivering"] + "건", stDone: state.completed + "건",
    policyText: strategy, reasonText: reason, aiDetail: makeBriefing(state, counts, risky), conf: state.visits + "회",
    q2: state.values?.[action]?.toFixed(2) ?? "–",
    focusBottleneck: bottleneck.count ? bottleneck.name + " " + bottleneck.count + "건" : "대기 공정 없음",
    focusTarget: risky.length ? risky.slice(0, 3).map(order => "#" + order.id).join(", ") : "지연 위험 주문 없음",
    delayAlerts: risky.length ? risky.slice(0, 3).map(order => `#${order.id} ${order.menu}`).join(" · ") : "지연 위험 주문 없음"
  };

  ["q1", "q2table", "q3"].forEach((id, index) => {
    fields[id] = state.values?.[index]?.toFixed(2) ?? "–";
    qs("#" + id).closest("tr").classList.toggle("sel", action === index);
  });

  stations.forEach((station, index) => {
    const orders = kitchenOrders.filter(order => order.line === station.key);
    const cooking = orders.filter(order => order.stage === "stage-cooking").length;
    fields["kb" + (index + 1)] = cooking + "건";
    fields["stationWait" + index] = orders.length - cooking + "건";
    fields[station.gauge] = Math.min(100, Math.round(100 * orders.length / station.capacity)) + "%";
    qs("#stationText" + index).setAttribute("value", `Cooking: ${cooking}\nQueue: ${orders.length - cooking}`);
  });
  fields.kb4 = counts["stage-done"] + "건";
  qs("#stationText3").setAttribute("value", "Ready: " + counts["stage-done"]);

  Object.entries(fields).forEach(([id, value]) => {
    const element = document.getElementById(id);
    if (element.textContent !== String(value)) element.textContent = value;
  });

  qs("#riderList").replaceChildren(...state.riders.map(rider => {
    const card = document.createElement("div");
    card.className = "rider-card";
    const title = document.createElement("b");
    title.textContent = `🛵 ${rider.name} · ${rider.status}`;
    const detail = document.createElement("small");
    const targets = rider.assignedOrders.filter(order => rider.targetOrderIds.includes(order.id));
    const phase = riderPhases[rider.motion]?.label;
    detail.textContent = phase && targets.length
      ? `${phase} · ${targets.map(order => `#${order.id} ${order.menu}`).join(", ")}`
      : `담당 주문 ${rider.orders}건 · ${rider.speed}km/h`;
    card.append(title, detail);
    const waiting = rider.assignedOrders.filter(order => !rider.targetOrderIds.includes(order.id));
    if (waiting.length) {
      const queued = document.createElement("small");
      queued.textContent = waiting.map(order => `#${order.id} ${order.pickedUp ? "배달 순서 대기" : "픽업 순서 대기"}`).join(" · ");
      card.append(queued);
    }
    return card;
  }));
  const rows = qs("#delayRows");
  rows.replaceChildren();
  risky.slice(0, 8).forEach(order => {
    const late = state.simSec - order.deadlineSec;
    const columns = ["#" + order.id, order.menu, late > 0 ? Math.ceil(late / 60) + "분" : "지연 위험",
      orderLabels[order.status] || order.status, order.deadline];
    const row = rows.insertRow();
    columns.forEach(value => { row.insertCell().textContent = value; });
  });
  if (!risky.length) {
    const cell = rows.insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = "지연 위험 주문 없음";
  }

  const sceneOrders = [...state.orders.filter(order => order.stage === "stage-done"), ...kitchenOrders];
  for (let index = 0; index < 4; index++) {
    const order = sceneOrders[index];
    const entity = qs("#ord" + index);
    entity.setAttribute("visible", Boolean(order));
    if (!order) continue;
    const ready = order.stage === "stage-done";
    const x = ready ? -12 + index * 1.5 : (stations.find(station => station.key === order.line)?.x ?? -5);
    entity.setAttribute("position", `${x} ${1.15 + index * .27} ${ready ? -2.8 : -5.1}`);
    qs("#orderBadge" + index).setAttribute("color", orderStages[order.stage].color);
    qs("#orderLabel" + index).setAttribute("value", `#${order.id}\n${orderStages[order.stage].short}`);
  }
  const sceneRiders = [...state.riders].sort((a, b) => Number(b.orders > 0) - Number(a.orders > 0) || a.id - b.id);
  for (let index = 0; index < 5; index++) {
    const rider = sceneRiders[index];
    const entity = qs("#rider" + index);
    entity.setAttribute("visible", Boolean(rider));
    if (!rider) continue;
    const [lat, lng] = rider.latlng;
    const x = -2 + Math.max(-9, Math.min(9, (lng - 126.8413) * 210));
    const z = 6 - Math.max(-3.9, Math.min(3.9, (lat - 37.5427) * 90));
    entity.setAttribute("position", `${x} .38 ${z}`);
    const phase = riderPhases[rider.motion];
    const orderNumbers = rider.targetOrderIds.map(id => "#" + id).join(" ");
    qs("#riderBadge" + index).setAttribute("color", phase?.color || "#38bdf8");
    qs("#rtxt" + index).setAttribute("value", `RIDER ${rider.id}\n${phase?.short || "AVAILABLE"}\n${orderNumbers}`);
  }
  qs("#board3d").setAttribute("value", `SIM ${state.clock}\nCook: ${counts["stage-cooking"]}  Ready: ${counts["stage-done"]}\nPicked up: ${counts["stage-delivering"]}  Risk: ${risky.length}\nAvailable riders: ${state.available}`);
  qs("#speech3d").setAttribute("value", action < 0 ? "Waiting for orders" : ["Cook now", "Cook after dispatch", "Partial cooking"][action]);
}

document.addEventListener("DOMContentLoaded", () => {
  const scene = qs("a-scene");
  const sceneStatus = qs("#sceneStatus");
  const showScene = () => {
    sceneStatus.hidden = true;
    if (!qs("#tab-metaverse").classList.contains("active")) scene.pause();
    scene.canvas?.addEventListener("webglcontextlost", () => {
      sceneStatus.hidden = false;
      sceneStatus.textContent = "3D 그래픽 연결이 끊겼습니다. 브라우저를 새로고침하세요.";
    });
  };
  if (scene.renderStarted) showScene();
  else scene.addEventListener("renderstart", showScene, { once: true });
  if (!window.AFRAME) {
    sceneStatus.textContent = "3D 실행 파일을 찾을 수 없습니다. vendor 폴더를 확인하세요.";
  } else {
    setTimeout(() => {
      if (!scene.renderStarted) {
        sceneStatus.hidden = false;
        sceneStatus.textContent = "3D 화면을 시작하지 못했습니다. 브라우저의 WebGL 및 그래픽 가속 설정을 확인하세요. 지도 탭과 운영 지표는 계속 사용할 수 있습니다.";
      }
    }, 12000);
  }

  window.addEventListener("message", event => {
    if (event.source !== simulatorFrame.contentWindow ||
        event.origin !== (simulatorOrigin === "*" ? "null" : simulatorOrigin) ||
        event.data?.type !== "delivery-simulator:state") return;
    renderSimulator(event.data);
    qs("#integratedStart").disabled = event.data.running;
    qs("#integratedPause").disabled = !event.data.running;
    qs("#referenceOrder").disabled = !event.data.running;
  });
  simulatorFrame.addEventListener("load", () => requestSimulator());
  requestSimulator();
  setInterval(() => requestSimulator(), 500);
});
