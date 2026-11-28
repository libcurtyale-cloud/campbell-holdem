import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const FELT_Y = 0.0674;
const CHIP_HEIGHT = 0.0055;
const CHIP_DIAMETER = 0.062;
const MAX_INSTANCES_PER_COLOR = 600;

const CHIP_COLORS = [
  { key: 'black', value: 500, tex: '/models/chips/black.jpg' },
  { key: 'green', value: 100, tex: '/models/chips/green.jpg' },
  { key: 'blue', value: 25, tex: '/models/chips/blue.jpg' },
  { key: 'red', value: 5, tex: '/models/chips/red.jpg' },
  { key: 'white', value: 1, tex: '/models/chips/white.jpg' },
];

const DEFAULT_CAM_POS = new THREE.Vector3(0, 1.52, 1.62);
const DEFAULT_CAM_TARGET = new THREE.Vector3(0, 0.06, 0);

// Deterministic pseudo-random helper for stable chip stack jitter
function seededRand(seed) {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function breakdownChips(amount, maxTotal = 44) {
  if (!amount || amount <= 0) return [];
  const counts = {};
  let rem = Math.floor(amount);

  for (const c of CHIP_COLORS) {
    const n = Math.floor(rem / c.value);
    if (n > 0) {
      counts[c.key] = n;
      rem -= n * c.value;
    }
  }

  let total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total === 0 && amount > 0) {
    counts.white = 1;
    total = 1;
  }

  // Scale down proportionally if stack is huge so it stays neat on the table
  if (total > maxTotal) {
    const scale = maxTotal / total;
    for (const k of Object.keys(counts)) {
      counts[k] = Math.max(1, Math.round(counts[k] * scale));
    }
  }

  const result = [];
  for (const c of CHIP_COLORS) {
    if (counts[c.key] > 0) {
      result.push({ key: c.key, count: counts[c.key] });
    }
  }
  return result;
}

export class PokerScene3D {
  constructor(canvas, onProjectedSeats) {
    this.canvas = canvas;
    this.onProjectedSeats = onProjectedSeats;
    this.disposed = false;
    this.ready = false;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x07100b);
    this.scene.fog = new THREE.FogExp2(0x07100b, 0.14);

    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;

    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.05, 30);
    this.camera.position.copy(DEFAULT_CAM_POS);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.target.copy(DEFAULT_CAM_TARGET);
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.95;
    this.controls.maxDistance = 3.1;
    this.controls.minPolarAngle = 0.22;
    this.controls.maxPolarAngle = 1.15;
    this.controls.update();

    this.setupLights();
    this.setupFloor();
    this.setupDealerButton();

    this.chipMeshes = {};
    this.staticChips = {
      white: [],
      red: [],
      blue: [],
      green: [],
      black: [],
    };
    this.flyingChips = [];
    this.seatAnchors = [];
    this.prevSnapshot = null;

    this._dummy = new THREE.Object3D();
    this._projVec = new THREE.Vector3();

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);

    this.loadModels().catch((err) => {
      console.error('3D asset load error:', err);
    });

    this.lastTime = performance.now();
    this.animate();
  }

  setupLights() {
    const hemi = new THREE.HemisphereLight(0xe6f2ea, 0x101c15, 0.95);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff4e0, 2.2);
    keyLight.position.set(1.1, 2.8, 1.4);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 7;
    keyLight.shadow.camera.left = -1.3;
    keyLight.shadow.camera.right = 1.3;
    keyLight.shadow.camera.top = 1.3;
    keyLight.shadow.camera.bottom = -1.3;
    keyLight.shadow.bias = -0.0004;
    this.scene.add(keyLight);

    const rimLight = new THREE.PointLight(0x6bd49b, 0.8, 6);
    rimLight.position.set(-1.6, 1.4, -1.4);
    this.scene.add(rimLight);

    const warmFill = new THREE.PointLight(0xffd28a, 0.7, 5);
    warmFill.position.set(0, 1.6, 0);
    this.scene.add(warmFill);
  }

  setupFloor() {
    const geo = new THREE.CircleGeometry(6, 48);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x09130d,
      roughness: 0.92,
      metalness: 0.05,
    });
    const floor = new THREE.Mesh(geo, mat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.898;
    floor.receiveShadow = true;
    this.scene.add(floor);
  }

  setupDealerButton() {
    const group = new THREE.Group();
    const baseGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.007, 28);
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0xf7f4eb,
      roughness: 0.35,
      metalness: 0.1,
    });
    const disc = new THREE.Mesh(baseGeo, baseMat);
    disc.castShadow = true;
    disc.receiveShadow = true;
    group.add(disc);

    const rimGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.0075, 28);
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0xe6b84c,
      roughness: 0.3,
      metalness: 0.55,
    });
    const rim = new THREE.Mesh(rimGeo, rimMat);
    group.add(rim);

    group.visible = false;
    this.dealerButton = group;
    this.scene.add(group);
  }

  async loadModels() {
    const loader = new GLTFLoader();
    const texLoader = new THREE.TextureLoader();

    const [tableGltf, chipGltf] = await Promise.all([
      loader.loadAsync('/models/poker_table.glb'),
      loader.loadAsync('/models/chip.glb'),
    ]);

    const tableRoot = tableGltf.scene;
    tableRoot.traverse((child) => {
      if (child.isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    this.scene.add(tableRoot);

    // Extract chip geometry & PBR material
    let chipMesh = null;
    chipGltf.scene.traverse((child) => {
      if (child.isMesh && !chipMesh) chipMesh = child;
    });

    if (!chipMesh) return;

    const chipGeo = chipMesh.geometry.clone();
    const baseMat = chipMesh.material;
    const flipY = baseMat.map ? baseMat.map.flipY : false;

    for (const c of CHIP_COLORS) {
      const tex = texLoader.load(c.tex);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.flipY = flipY;
      tex.anisotropy = 4;

      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        normalMap: baseMat.normalMap || null,
        roughnessMap: baseMat.roughnessMap || null,
        metalnessMap: baseMat.metalnessMap || null,
        roughness: baseMat.roughness ?? 0.45,
        metalness: baseMat.metalness ?? 0.15,
      });

      const inst = new THREE.InstancedMesh(chipGeo, mat, MAX_INSTANCES_PER_COLOR);
      inst.count = 0;
      inst.castShadow = true;
      inst.receiveShadow = true;
      inst.frustumCulled = false;
      this.chipMeshes[c.key] = inst;
      this.scene.add(inst);
    }

    this.ready = true;
    if (this.pendingState) {
      this.updateState(this.pendingState);
      this.pendingState = null;
    }
  }

  resetCamera() {
    this.camera.position.copy(DEFAULT_CAM_POS);
    this.controls.target.copy(DEFAULT_CAM_TARGET);
    this.controls.update();
  }

  resize() {
    if (this.disposed) return;
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  getSeatAngle(index, total, selfIndex) {
    // Place local player at front (+Z, angle = PI/2), others clockwise around the table
    const offset = selfIndex >= 0 ? selfIndex : 0;
    const relIdx = (index - offset + total) % total;
    return Math.PI / 2 + (relIdx / total) * Math.PI * 2;
  }

  getSeatCoords(angle, radius) {
    return {
      x: Math.cos(angle) * radius,
      z: Math.sin(angle) * radius,
    };
  }

  buildStackMatrices(targetLists, centerX, centerZ, angle, amount, seedBase, maxChips = 40) {
    const groups = breakdownChips(amount, maxChips);
    if (!groups.length) return;

    const maxPerCol = 10;
    const cols = [];
    for (const g of groups) {
      let rem = g.count;
      while (rem > 0) {
        const take = Math.min(rem, maxPerCol);
        cols.push({ key: g.key, count: take });
        rem -= take;
      }
    }

    // Arrange columns along tangent to the table edge
    const tx = -Math.sin(angle);
    const tz = Math.cos(angle);
    const spacing = CHIP_DIAMETER * 1.12;
    const startOffset = -((cols.length - 1) * spacing) / 2;

    cols.forEach((col, colIdx) => {
      const along = startOffset + colIdx * spacing;
      // Slight arc inward for multi-column stacks
      const rowOffset = Math.floor(colIdx / 4) * (CHIP_DIAMETER * 1.1);
      const colX = centerX + tx * along - Math.cos(angle) * rowOffset;
      const colZ = centerZ + tz * along - Math.sin(angle) * rowOffset;

      for (let i = 0; i < col.count; i++) {
        const seed = seedBase + colIdx * 31 + i;
        const jx = (seededRand(seed) - 0.5) * 0.0022;
        const jz = (seededRand(seed + 7) - 0.5) * 0.0022;
        const rotY = seededRand(seed + 13) * Math.PI * 2;
        const y = FELT_Y + CHIP_HEIGHT * 0.5 + i * CHIP_HEIGHT;

        targetLists[col.key].push({
          x: colX + jx,
          y,
          z: colZ + jz,
          rotY,
        });
      }
    });
  }

  spawnFlyingChips(fromX, fromZ, toX, toZ, amount, delayStep = 0.04) {
    const groups = breakdownChips(amount, 10);
    let idx = 0;
    for (const g of groups) {
      const count = Math.min(g.count, 4);
      for (let i = 0; i < count; i++) {
        const jx = (Math.random() - 0.5) * 0.04;
        const jz = (Math.random() - 0.5) * 0.04;
        this.flyingChips.push({
          key: g.key,
          from: new THREE.Vector3(fromX, FELT_Y + 0.03, fromZ),
          to: new THREE.Vector3(toX + jx, FELT_Y + CHIP_HEIGHT * (0.5 + i), toZ + jz),
          progress: -idx * delayStep,
          duration: 0.42,
          arcHeight: 0.14 + Math.random() * 0.06,
          spin: (Math.random() - 0.5) * 8,
        });
        idx++;
      }
    }
  }

  updateState(roomState) {
    if (!roomState) return;
    if (!this.ready) {
      this.pendingState = roomState;
      return;
    }

    const players = roomState.players || [];
    const game = roomState.game || {};
    const total = Math.max(1, players.length);
    const selfIndex = players.findIndex((p) => p.isSelf);

    // Clear static chip lists
    for (const k of Object.keys(this.staticChips)) {
      this.staticChips[k].length = 0;
    }

    this.seatAnchors = [];
    let dealerPos = null;

    // Detect deltas for physical flying chip animations
    const prev = this.prevSnapshot;

    players.forEach((p, idx) => {
      const angle = this.getSeatAngle(idx, total, selfIndex);
      const stackPos = this.getSeatCoords(angle, 0.58);
      const betPos = this.getSeatCoords(angle, 0.36);
      const hudPos = this.getSeatCoords(angle, 0.78);

      this.seatAnchors.push({
        id: p.id,
        worldPos: new THREE.Vector3(hudPos.x, FELT_Y + 0.06, hudPos.z),
      });

      if (p.isDealer) {
        const dAngle = angle + 0.22;
        const dCoords = this.getSeatCoords(dAngle, 0.47);
        dealerPos = new THREE.Vector3(dCoords.x, FELT_Y + 0.004, dCoords.z);
      }

      // Player's stack chips
      if (p.chips > 0) {
        this.buildStackMatrices(
          this.staticChips,
          stackPos.x,
          stackPos.z,
          angle,
          p.chips,
          idx * 1000,
          36
        );
      }

      // Player's current bet chips in front of seat
      if (p.currentBet > 0) {
        this.buildStackMatrices(
          this.staticChips,
          betPos.x,
          betPos.z,
          angle,
          p.currentBet,
          idx * 1000 + 500,
          20
        );
      }

      // Animate bet increase from seat stack -> bet zone
      if (prev) {
        const prevP = prev.players.find((op) => op.id === p.id);
        if (prevP && p.currentBet > prevP.currentBet) {
          this.spawnFlyingChips(
            stackPos.x,
            stackPos.z,
            betPos.x,
            betPos.z,
            p.currentBet - prevP.currentBet
          );
        }
      }
    });

    // Center pot chips
    if (game.pot > 0) {
      this.buildStackMatrices(this.staticChips, 0, 0, 0, game.pot, 9000, 48);
    }

    // Animate pot sweep or showdown payout
    if (prev && game.phase === 'showdown' && prev.phase !== 'showdown' && game.winners?.length) {
      for (const w of game.winners) {
        const wIdx = players.findIndex((p) => p.id === w.playerId);
        if (wIdx >= 0) {
          const angle = this.getSeatAngle(wIdx, total, selfIndex);
          const stackPos = this.getSeatCoords(angle, 0.58);
          this.spawnFlyingChips(0, 0, stackPos.x, stackPos.z, w.amount || game.pot || 100, 0.03);
        }
      }
    }

    if (dealerPos) {
      this.dealerButton.position.copy(dealerPos);
      this.dealerButton.visible = true;
    } else {
      this.dealerButton.visible = false;
    }

    this.prevSnapshot = {
      phase: game.phase,
      pot: game.pot || 0,
      players: players.map((p) => ({ id: p.id, currentBet: p.currentBet || 0, chips: p.chips || 0 })),
    };
  }

  animate() {
    if (this.disposed) return;
    requestAnimationFrame(() => this.animate());

    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    this.controls.update();

    if (this.ready) {
      // Update flying chips
      for (let i = this.flyingChips.length - 1; i >= 0; i--) {
        const fc = this.flyingChips[i];
        fc.progress += dt / fc.duration;
        if (fc.progress >= 1) {
          this.flyingChips.splice(i, 1);
        }
      }

      // Upload static + flying chip matrices to InstancedMeshes
      for (const c of CHIP_COLORS) {
        const inst = this.chipMeshes[c.key];
        if (!inst) continue;

        let count = 0;
        const list = this.staticChips[c.key];
        for (let i = 0; i < list.length && count < MAX_INSTANCES_PER_COLOR; i++) {
          const item = list[i];
          this._dummy.position.set(item.x, item.y, item.z);
          this._dummy.rotation.set(0, item.rotY, 0);
          this._dummy.updateMatrix();
          inst.setMatrixAt(count++, this._dummy.matrix);
        }

        for (let i = 0; i < this.flyingChips.length && count < MAX_INSTANCES_PER_COLOR; i++) {
          const fc = this.flyingChips[i];
          if (fc.key !== c.key || fc.progress < 0) continue;
          const t = fc.progress;
          const ease = 1 - Math.pow(1 - t, 3);
          const x = THREE.MathUtils.lerp(fc.from.x, fc.to.x, ease);
          const z = THREE.MathUtils.lerp(fc.from.z, fc.to.z, ease);
          const baseY = THREE.MathUtils.lerp(fc.from.y, fc.to.y, ease);
          const y = baseY + Math.sin(t * Math.PI) * fc.arcHeight;
          this._dummy.position.set(x, y, z);
          this._dummy.rotation.set(Math.sin(t * Math.PI) * 0.45, fc.spin * t, 0);
          this._dummy.updateMatrix();
          inst.setMatrixAt(count++, this._dummy.matrix);
        }

        inst.count = count;
        inst.instanceMatrix.needsUpdate = true;
      }
    }

    this.renderer.render(this.scene, this.camera);

    // Project 3D seat anchors to 2D screen coordinates for crisp 2D HUD badges
    if (this.onProjectedSeats && this.seatAnchors.length) {
      const w = this.canvas.clientWidth || window.innerWidth;
      const h = this.canvas.clientHeight || window.innerHeight;
      const projected = this.seatAnchors.map((a) => {
        this._projVec.copy(a.worldPos).project(this.camera);
        const x = (this._projVec.x * 0.5 + 0.5) * w;
        const y = (-this._projVec.y * 0.5 + 0.5) * h;
        return { id: a.id, x, y, visible: this._projVec.z < 1 };
      });
      this.onProjectedSeats(projected);
    }
  }

  dispose() {
    this.disposed = true;
    window.removeEventListener('resize', this._onResize);
    this.controls.dispose();
    this.renderer.dispose();
  }
}
