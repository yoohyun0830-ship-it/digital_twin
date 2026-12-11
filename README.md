<div align="center">

<img src="./assets/readme/banner.png" width="100%" alt="Delivery Twin — Reinforcement Learning for Delivery Operations"/>

# Delivery Twin

**디지털 트윈과 강화학습을 활용한 배달 운영 최적화**

<img src="https://img.shields.io/badge/JavaScript-D6B64C?style=flat-square" alt="JavaScript"/> <img src="https://img.shields.io/badge/Python-3776AB?style=flat-square" alt="Python"/> <img src="https://img.shields.io/badge/Q--Learning-8875BD?style=flat-square" alt="Q-Learning"/> <img src="https://img.shields.io/badge/Digital%20Twin-5579BC?style=flat-square" alt="Digital Twin"/>

<sub>2025.09.12 – 2026.09.30 | 캡스톤디자인 · 졸업작품</sub>

[프로젝트 소개](#overview) · [서비스 흐름](#screens) · [시스템 구조](#architecture) · [담당 역할](#contribution) · [핵심 구현](#implementation) · [실행 방법](#getting-started)

</div>

---

<a id="overview"></a>
## 01. 프로젝트 소개

Delivery Twin은 음식점의 주문·조리·배차·픽업·배송 과정을 가상 운영 환경에서 재현하고, 조리 완료 시점과 라이더 도착 시점의 불일치로 발생하는 대기를 줄이기 위해 강화학습 기반 조리 전략을 비교하는 의사결정 지원 시스템입니다.

| 항목 | 내용 |
| --- | --- |
| 기간 | 2025.09.12 ~ 2026.09.30 |
| 구분 | 캡스톤디자인 / 졸업작품 |
| 대상 문제 | 음식 대기, 라이더 대기, 고객 지연의 상충 관계 |
| 핵심 기술 | Digital Twin, MDP, Q-learning, JavaScript, Python |
| 담당 | 주제 기획, 시뮬레이션 및 화면 구현, 팀 공동 Q-learning 구현과 학습 |
| 수상 | ICT AWARD KOREA 2026 장려상 · 교내 졸업작품 경진대회 은상 |

### 연구 질문

운영 상태에 따라 조리 전략을 바꾸면 고정된 즉시 조리 정책보다 음식과 라이더의 대기시간을 효과적으로 줄일 수 있는가? 이를 확인하기 위해 현실의 배달 운영을 디지털 트윈으로 모사하고, 상태별 정책을 Q-learning으로 학습한 뒤 동일한 실험 맥락의 KPI를 비교했습니다.

### 개발 배경

주문과 동시에 음식을 조리하면 라이더가 늦게 도착했을 때 음식이 대기합니다. 반대로 라이더 배차 후 조리를 시작하면 라이더가 매장에서 기다릴 수 있습니다. 한 가지 전략을 고정하는 대신 주방 혼잡도, 라이더 가용도, 예상 조리시간 등 상황에 따라 조리 시점을 선택하는 정책을 설계했습니다.

| 전략 | 특성 |
| --- | --- |
| 즉시 조리 | 주문 시점에 조리를 시작해 고객 지연을 줄일 수 있으나 음식 대기 위험 존재 |
| 부분 조리 | 일부 준비를 먼저 수행해 조리 완료 시점을 조정 |
| 배차 후 조리 | 라이더 배차 시점을 고려해 조리하지만 라이더 대기가 늘 수 있음 |

<a id="screens"></a>
## 02. 프로젝트 목적 및 시뮬레이션 흐름

<p align="center"><img src="./assets/readme/workflow.png" width="100%" alt="배달 운영에서 조리 시점과 배차 시점의 불일치 문제"/></p>

이 프로젝트에서 중요한 것은 배달 완료시간만 줄이는 것이 아닙니다. 조리가 끝난 음식이 라이더를 기다리거나 라이더가 음식이 완성될 때까지 기다리는 두 가지 비용을 동시에 고려해야 합니다. **상황에 따라 조리 시작 시점을 조정하여 음식점·라이더·고객 사이의 대기 비용을 낮추는 것**이 연구 목표입니다.

| 가상 환경 구성 | 역할 |
| --- | --- |
| 주문 생성 및 배차 | 주문 유입과 라이더 가용 상태를 재현 |
| 주방 시뮬레이션 | 조리·포장 공정 및 대기열을 구현 |
| 지도 시뮬레이션 | 화곡동 지도 기반 라이더 이동 경로를 표현 |
| 3D 운영 공간 | 주문·조리·픽업·배송 상태를 가시화 |
| 운영 모니터링 | 공정별 대기 주문, 지연 원인, 라이더 상태와 학습 전략 확인 |

> 위 이미지는 구현 화면이 아닌 연구 목적 및 시스템 작동 원리를 설명하는 개념도입니다.

<a id="architecture"></a>
## 03. 시스템 구조

<p align="center"><img src="./assets/readme/architecture.png" width="100%" alt="디지털 트윈 및 강화학습 전체 개념 구조"/></p>

```mermaid
flowchart LR
    A[주문 및 운영 환경 설정] --> B[시뮬레이션 엔진]
    B --> C[주방 / 라이더 / 배달 상태]
    C --> D[MDP 상태 추출]
    D --> E[Q-learning 조리 전략]
    E --> B
    B --> F[KPI 및 이벤트 기록]
    F --> G[지도 / 3D / 운영 대시보드]
```

| 영역 | 역할 |
| --- | --- |
| 시뮬레이션 | 주문 발생, 조리·배차·배송 및 상태 변화 재현 |
| 학습 | 운영 상태를 MDP로 표현하고 상태별 조리 전략 Q값 갱신 |
| 시각화 | 지도 및 3D 공간에서 운영 상태와 병목을 확인 |
| 실험 분석 | 동일한 실험 조건에서 기존 전략과 학습 전략을 KPI로 비교 |

기존 연구 과정에서 AnyLogic을 이용한 시뮬레이션 개선도 수행했으며, 현재 공개 저장소는 HTML/CSS/JavaScript 기반 웹 시뮬레이션 화면을 중심으로 구성되어 있습니다. 별도 연구용 학습 코드 전체가 공개되어 있다고 가정하지 않습니다.

<a id="contribution"></a>
## 04. 담당 역할 | 허유현

| 영역 | 담당 내용 |
| --- | --- |
| 문제 정의 | 주문–조리–배차 시점 불일치와 운영 성과 지표 도출에 참여 |
| 시뮬레이션 | 배달 운영 흐름을 가상 환경에 구현 |
| 화면 구현 | 지도, 가상 운영 공간, 공정·라이더 상태 시각화 |
| 강화학습 | 팀 공동 Q-learning 구현과 반복 학습 수행 (보상 함수 설계는 팀원 담당) |
| 실험 분석 | 고정 조리전략과 학습 전략의 운영 KPI 비교 및 결과 해석 |

<a id="implementation"></a>
## 05. 핵심 구현 | MDP 및 Q-learning

### 모델 선정 이유

의사결정은 순차적으로 이루어지고 현재 행동이 다음 주문과 라이더의 대기 상태에 영향을 미칩니다. 상태와 행동을 이산적으로 정의할 수 있으므로, 정책의 판단 근거를 Q-table로 비교하기 쉬운 Q-learning을 선택했습니다.

<p align="center"><img src="./assets/readme/learning.png" width="100%" alt="MDP 및 Q-learning 학습 과정"/></p>

| 구성 요소 | 정의 |
| --- | --- |
| State | 라이더 가용도, 예상 조리시간, 주방 혼잡도, 시간대 등으로 구성된 360개 상태 |
| Action | 즉시 조리 / 부분 조리 / 배차 후 조리 (3개) |
| Reward | 음식 대기, 라이더 대기, 고객 지연에 대한 가중 비용의 음수 |
| Q-table | 360 × 3 = 1,080개 상태–행동 가치 |

보상 함수 (팀 연구 설계): `r = -(3F + 2W + 5D)`

- F: 음식 대기시간, W: 라이더 대기시간, D: 고객 지연시간
- 각각의 지연에 비용을 부과하여 대기시간 하나만 최적화하는 문제를 방지합니다.

Q-learning 업데이트:

```text
Q(s, a) ← Q(s, a) + η [r + γ max Q(s', a') − Q(s, a)]
```

운영 상태 관측 → 조리전략 선택 → 시뮬레이션 실행 → 보상 계산 → Q값 갱신을 반복합니다. 학습 후에는 상태별 Q값이 높은 행동을 선택해 기준 전략과 비교합니다.

## 06. 실험 결과

### 기존 즉시 조리 vs Q-learning

<p align="center"><img src="./assets/readme/results.png" width="100%" alt="시뮬레이션 실험 결과 및 개선율"/></p>

| 운영 KPI | 기존 방식 | Q-learning | 결과 방향 |
| --- | ---: | ---: | --- |
| 음식 대기시간 | 0.9분 | 0.2분 | 감소 |
| 라이더 대기시간 | 3.3분 | 2.8분 | 감소 |
| 고객 지연시간 | 0.7분 | 0.5분 | 감소 |
| 평균 GAP | 4.2분 | 2.9분 | 감소 |
| 평균 완료시간 | 22.8분 | 22.1분 | 감소 |

포트폴리오의 보고서 기준 개선율은 음식 대기시간 **82.9% 감소**, 평균 GAP **30.0% 감소**, 평균 보상 **27.3% 개선**입니다. 표에 표시한 평균값은 소수 첫째 자리로 반올림되어 있으므로 이 값으로 재계산한 비율과 차이가 날 수 있습니다.

> 실험의 핵심은 전체 완료시간을 크게 단축하는 것뿐 아니라 조리 완료와 라이더 도착 시점을 동기화하는 데 있습니다. 이 수치는 시뮬레이션 실험 결과이며 실제 배달 플랫폼의 운영 실적이 아닙니다.

## 07. 트러블슈팅 및 기술적 판단

| 문제 | 접근 방식 |
| --- | --- |
| 즉시 조리 또는 배차 후 조리의 고정 전략은 상황에 따라 비효율 발생 | 상태별 3개 행동을 선택하는 MDP 및 Q-learning 적용 |
| 완료시간만 사용하면 음식 대기와 라이더 대기의 상충 관계가 드러나지 않음 | 다중 KPI와 가중 보상으로 평가 |
| 숫자만으로는 병목이 발생하는 과정을 해석하기 어려움 | 지도·3D 공간·주방 구역·지연 주문 화면 구현 |

## 08. 성과 및 향후 개선 방향

- ICT AWARD KOREA 2026 장려상
- 교내 졸업작품 경진대회 은상
- 실제 플랫폼 배차 정책을 더 정교하게 모델링하고 메뉴별 품질 변화, 계절·날씨 및 주문 변동을 반영하는 방향으로 확장할 수 있습니다.

## 09. 저장소 구조

```text
digital_twin/
├── vendor/
├── app.js
├── index.html
├── metaverse-scene.js
├── metaverse.js
├── simulator.html
└── style.css
```

<a id="getting-started"></a>
## 10. 실행 방법

현재 공개 저장소의 웹 화면은 로컬 정적 HTTP 서버를 통해 실행할 수 있습니다.

```powershell
git clone https://github.com/yoohyun0830-ship-it/digital_twin.git
cd digital_twin
py -m http.server 8000
```

브라우저에서 `http://localhost:8000/` 또는 `http://localhost:8000/simulator.html`을 열어 확인합니다. 지도 등 외부 리소스가 필요한 경우 인터넷 연결이 필요할 수 있습니다. Python 학습 코드 및 실험 재현용 설정은 별도 연구 자료가 필요한 경우가 있으므로 위 명령은 웹 시뮬레이터 실행 안내입니다.

---

<div align="center">
<img src="./assets/readme/icon.png" width="52" alt="프로젝트 아이콘"/>
<br/>
<sub>Delivery Twin · Simulation, Reinforcement Learning & Decision Support</sub></div>
