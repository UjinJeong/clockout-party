# 시점 돌려 보기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 화면을 끌어서 시점을 좌우 90도까지 돌리고, 걷기·가리는 벽·소리·내 캐릭터가 그 시점에 맞게 따라온다.

**Architecture:** 시점 각도 `yaw`(라디안, 0 = 지금의 정면) 하나를 `Party`가 갖고, 순수 함수(`cameraPose`, `screenToMap`, `ViewDrag`)로 계산한다. 서버와 shared는 바뀌지 않는다(위치와 `dir`만 보내는 지금 그대로).

**Tech Stack:** TypeScript, three.js, Vitest, Playwright(화면 확인)

**Spec:** `docs/superpowers/specs/2026-11-30-camera-rotate-design.md`

## Global Constraints

- `yaw` 범위: ±`Math.PI / 2`. 양수 = 카메라가 캐릭터의 +x 쪽으로 돌아가 −x(왼쪽 벽)를 본다.
- `yaw = 0`일 때 카메라·걷기·소리·벽 흐리기는 지금과 완전히 같다(기존 테스트가 그대로 통과).
- 끌기: 8px 넘게 움직여야 끌기. 화면 너비만큼 끌면 `2π/3`(120도). 가로만 쓴다. 오른쪽으로 끌면 `yaw`가 커진다.
- 키보드 회전 키, 위아래 기울이기, 서버 값 추가는 하지 않는다.
- 커밋 메시지는 한국어, `Co-Authored-By` 줄 유지(CLAUDE.md).

## Review Focus

- 끄는 도중 두 번째 손가락이 닿음 → 회전을 멈추고 확대만 한다(그 손가락들은 떼어도 걷지 않는다).
- 앉아 있거나 누운 채로 끌기 → 일어나지 않는다(끌기는 "조종"이 아니다).
- 끄는 도중 포인터가 취소됨(전화, 창 밖으로 나감) → 끌기가 끝나고 다음 톡 누르기가 정상 동작한다.
- 멀리 보기(zoom 1)에서 돌리기 → 캐릭터가 화면 안에 남는다.
- 마우스 오른쪽·가운데 버튼으로 끌기 → 아무 일도 없다.

---

### Task 1: 카메라가 `yaw`만큼 캐릭터를 중심으로 돈다

**Files:** Modify `client/src/game/camera.ts` · Test `client/test/camera.test.ts`

**Interfaces — Produces:**
- `export const YAW_MAX = Math.PI / 2`
- `export const clampYaw = (yaw: number) => number`
- `cameraPose(target, zoom, aspect, lift = 0, yaw = 0): CameraPose`
- `export function screenToMap(d: { x: number; z: number }, yaw: number): { x: number; z: number }` — 화면 기준 방향(x 오른쪽, z 카메라 쪽)을 지도 방향으로
- `export const viewDir = (yaw: number) => number` — 카메라가 보는 쪽을 캐릭터 `dir` 값으로 (`yaw = 0` → `Math.PI`)

- [ ] 실패하는 테스트: `yaw` 생략 = 기존 값 그대로 / `yaw = π/2`에서 `position.x − target.x ≈` 정면일 때의 `position.z − target.z`, 높이 같음 / `lookAt`이 target보다 −x 쪽 / `clampYaw(2) === YAW_MAX` / `screenToMap({x:0,z:-1}, π/2) ≈ {x:-1,z:0}`, `screenToMap(d, 0) = d` / `viewDir(π/2) ≈ -π/2`(−x를 봄)
- [ ] 구현: offset `(0,h,d)` → `(d·sin yaw, h, d·cos yaw)`, 바라보는 점 `(−ahead·sin yaw, lookY, −ahead·cos yaw)`. `nearWall` 올려다보기는 `cos(yaw)`(0 이상)를 곱한다. `screenToMap`: `x' = x·cos + z·sin`, `z' = −x·sin + z·cos`
- [ ] 통과 확인 후 커밋

### Task 2: 톡 누르기와 끌기 구분

**Files:** Create `client/src/game/viewDrag.ts` · Test `client/test/view-drag.test.ts`

**Interfaces — Produces:**
```ts
export const DRAG_SLOP = 8;                 // px
export const DRAG_TURN = (2 * Math.PI) / 3; // 화면 너비만큼 끌었을 때
export class ViewDrag {
  down(id: number, x: number, y: number): void;
  /** 끌기가 된 뒤의 yaw 변화량(라디안). 아직 톡 누르기 범위면 0. 다른 포인터면 0. */
  move(id: number, x: number, y: number, width: number): number;
  /** 뗐을 때: 이 포인터가 끌기였으면 true (걷지 않는다). */
  up(id: number): boolean;
  /** 두 손가락 확대가 시작됨·취소됨: 지금 끌기를 버린다. 버려진 포인터의 up()은 true. */
  cancel(): void;
  readonly dragging: boolean;
}
```
- [ ] 실패하는 테스트: 5px 움직이고 떼면 `up → false` / 8px를 넘는 순간에는 0을 주고(툭 튀지 않게 그 자리를 기준점으로 삼음) 그 뒤의 가로 움직임만 `dx / width × DRAG_TURN`으로 준다 / 세로로만 30px → 끌기이지만 변화량 0 / `cancel()` 뒤 `up → true`, `dragging === false` / 모르는 id의 `move`·`up` → 0·false
- [ ] 구현, 통과 확인, 커밋

### Task 3: `Party`에 연결 — 끌어서 돌리기, 화면 기준 걷기, 「↺ 정면」

**Files:** Modify `client/src/game/party.ts`, `client/src/ui/hud.ts`, `client/index.html`, `client/src/style.css` · Test `client/test/dom-ids.test.ts`(기존이 새 id를 검사), `client/test/walk-keys.test.ts`에 방향 한 건

**Interfaces — Consumes:** Task 1·2 전부. **Produces:** `Party.resetView(): void`, `PartyHooks.view(rotated: boolean): void`, `index.html`의 `#front-btn`(처음엔 `hidden`).

- [ ] `onPointerDown`: 마우스는 `button === 0`일 때만 `drag.down`, 터치는 지금 하던 `touches` 기록에 더해 `drag.down`. 두 번째 손가락이 닿으면 `drag.cancel()`.
- [ ] `onPointerMove`: `yawGoal = clampYaw(yawGoal + drag.move(...))`. 확대(pinch) 중에는 부르지 않는다.
- [ ] `onTap`(pointerup): `drag.up(id)`가 true면 걷기·그림·의자 판정을 하지 않고 끝낸다. `pointercancel`도 `drag.up`.
- [ ] `update`: `yaw += (yawGoal − yaw) × (1 − exp(−dt·10))`, `cameraPose(..., this.lift, this.yaw)`. `camTarget`의 x 가둠(`edge`)과 z 섞기는 `cos(yaw)`만큼만 쓰고 나머지는 캐릭터 위치를 그대로 따른다(돌렸을 때 캐릭터가 화면 밖으로 밀리지 않게).
- [ ] `moveSelf`: `controls.direction()`을 `screenToMap(d, this.yaw)`로 바꿔 쓴다. 끌기만으로는 `standUp()`하지 않는다(방향 입력이 있을 때만 — 지금 조건 그대로).
- [ ] `resetView()`: `yawGoal = 0`. `|yawGoal| > 0.05` 여부가 바뀔 때 `hooks.view(rotated)`.
- [ ] HUD: `#front-btn`(「↺ 정면」)을 `#view-btn` 앞에 두고, `view(rotated)`로 `hidden`을 바꾸고, 누르면 `party.resetView()`.
- [ ] 테스트: `screenToMap`으로 "90도 돌린 뒤 위 = −x"(Task 1에 있음)에 더해 dom-ids 통과. 전체 테스트·타입 검사 통과 후 커밋.

### Task 4: 내 캐릭터가 시점을 따라 본다

**Files:** Modify `client/src/avatar/animator.ts`, `client/src/game/party.ts` · Test `client/test/look.test.ts`

**Interfaces — Produces:**
- `BodyState.look?: number` — 몸이 향한 쪽에서 시점이 보는 쪽까지의 각(−π~π). 내 캐릭터만 넘긴다.
- `export const LOOK = { head: 0.9, body: 0.4, turnBeyond: 1.0, turnAfter: 0.6 } as const`

- [ ] 실패하는 테스트: `look = 0.5`로 1초 → `|head.rotation.y| ≈ 0.5`(±0.05), `bodyPivot`는 거의 0 / `look = 1.2` → 고개 `≤ LOOK.head`, 어깨 `> 0`이고 `≤ LOOK.body` / `look` 없음 → 0 / `moving: true`면 고개는 `look`의 0.35배까지만 / 어깨 너머 돌아보기(glance)가 재생 중이면 glance가 우선(기존 glance 테스트 그대로 통과)
- [ ] 구현: 부드럽게 따라가기(`1 − exp(−dt·8)`), 부호는 `look`과 같다.
- [ ] `party.ts`: 내 캐릭터에 `look = wrap(viewDir(yaw) − me.dir)`. 서 있고(`!moving`, 의자 아님, 도착·퇴장 중 아님) `|look| > LOOK.turnBeyond`가 `LOOK.turnAfter`초 이어지면 `me.dir`를 `viewDir(yaw)` 쪽으로 돌리고(`turn(me.dir, …, dt·6)`), `me.net.dir`와 함께 `conn.move(x, z, dir, false)`를 한 번 보낸다.
- [ ] 통과 확인, 커밋

### Task 5: 효과음의 좌우가 시점을 따른다

**Files:** Modify `client/src/audio/sound.ts`, `client/src/game/party.ts`(setListener 부르는 곳) · Test `client/test/sound.test.ts`

**Interfaces — Produces:** `setListener(x: number, z: number, yaw = 0)`. 좌우 계산에 `dx' = dx·cos(yaw) − dz·sin(yaw)`를 쓴다(크기 `gain`은 그대로).

- [ ] 실패하는 테스트: `yaw = 0`이면 기존 pan 그대로 / `yaw = π/2`에서 지도 −z 쪽(뒷벽 쪽) 소리는 오른쪽(pan > 0), +z 쪽 소리는 왼쪽
- [ ] 구현, 통과 확인, 커밋

### Task 6: 카메라와 캐릭터 사이에 낀 벽을 흐리게

**Files:** Modify `client/src/world/world.ts`(인터페이스), `client/src/world/walls.ts`, `client/src/world/gallery.ts`, `client/src/world/home.ts`, `client/src/world/pool.ts`, `client/src/game/party.ts`, `client/src/debug.ts` · Test `client/test/walls.test.ts`

**Interfaces — Produces:**
- `World.fadeOccluders(camera: THREE.Vector3, target?: THREE.Vector3): void`
- `walls.ts`: `export function between(cam: { x: number; z: number }, target: { x: number; z: number }, wall: { x0: number; x1: number; z0: number; z1: number }, pad = 0.3): boolean` — 카메라→캐릭터 선분이 벽의 바닥 사각형(여유 `pad`)을 지나는가

- [ ] 실패하는 테스트: 선분이 벽을 가로지르면 true / 벽이 캐릭터 뒤(카메라 반대편)면 false / 캐릭터가 벽에 붙어 있어도 카메라 쪽 벽만 true / 정면(`yaw = 0`)에서 옆 칸막이는 false
- [ ] 구현: 각 장소에서 높은 벽(전시장: 옆벽·칸막이의 뒤쪽 높은 부분, 홈·풀: 같은 방식의 높은 벽·지붕 기둥)의 재질을 벽마다 따로 두고(공유 재질이면 복제), `between`이면 불투명도 0.12, 아니면 1로 부드럽게. 지금 있는 문 위 벽(lintel) 흐리기는 그대로 둔다. `target`이 없으면 지금 동작 그대로.
- [ ] 통과 확인, 커밋

### Task 7: 화면으로 확인하고 올리기

- [ ] `npm test`, 세 묶음 타입 검사, `npm run build` 통과
- [ ] 자동 브라우저(Playwright + Chrome)로 로컬 서버에서: PC(1280×720)·휴대폰(390×844) × 전시장·홈파티·풀파티, 각각 정면 / 왼쪽 끝 / 오른쪽 끝 캡처. 전시장은 옆벽 그림 앞에 서서 그 그림이 정면으로 보이는지, 캐릭터가 벽에 가려지지 않는지 확인. 톡 눌러 걷기, 조이스틱 걷기, 두 손가락 확대, 「↺ 정면」도 한 번씩.
- [ ] 문제가 있으면 원인을 찾아 고치고 그 경우를 테스트로 남긴다.
- [ ] 설계 문서의 상태 줄을 "구현됨"으로 바꾸고 README의 조작 설명에 한 줄 추가, 커밋, `main`에 올린다.
