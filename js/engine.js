import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { getDiceSpec, buildDiceMaterials, readDieValue } from './diceGeometry.js';
import { soundEngine } from './sound.js';

export class DiceEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.theme = 'obsidian';
    this.activeDice = [];
    this.isRolling = false;
    this.rollStartTime = 0;
    this.stableSince = 0;
    this.onSettled = null;

    this.trayHalfW = 8.4;
    this.trayHalfD = 5.6;

    this._initScene();
    this._initPhysics();
    this._buildTray();
    this._bindResize();

    this.lastFrameTime = performance.now();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  _initScene() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b1015);
    this.scene.fog = new THREE.Fog(0x0b1015, 55, 110);

    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.5, 140);
    this._updateCameraForAspect(w / h);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    // 灯光：温暖主方向光 + 半球环境光 + 冷色轮廓补光
    const hemi = new THREE.HemisphereLight(0xf6ecd8, 0x162421, 0.9);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff1d6, 2.0);
    keyLight.position.set(7, 19, 8);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 4;
    keyLight.shadow.camera.far = 38;
    const d = 12;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x7ca6e0, 0.55);
    rimLight.position.set(-10, 10, -8);
    this.scene.add(rimLight);
  }

  _updateCameraForAspect(aspect) {
    // 竖屏手机自适应视野：放宽 FOV 并保持清晰明亮的俯视距离
    if (aspect < 0.85) {
      this.camera.fov = 52;
      const scale = Math.min(1.55, 1.02 / Math.max(aspect, 0.45));
      this.camera.position.set(0, 19.5 * scale, 9.2 * scale);
      this.camera.lookAt(0, 0, 0.8);
    } else {
      this.camera.fov = 40;
      const distanceScale = aspect < 1.1 ? 1.28 / Math.max(aspect, 0.85) : 1.0;
      this.camera.position.set(0, 17.5 * distanceScale, 11.2 * distanceScale);
      this.camera.lookAt(0, 0, 0.6);
    }
    this.camera.updateProjectionMatrix();
  }

  _initPhysics() {
    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -32, 0),
    });
    this.world.broadphase = new CANNON.NaiveBroadphase();
    this.world.solver.iterations = 14;
    this.world.allowSleep = true;

    this.dicePhysMat = new CANNON.Material('dice');
    this.floorPhysMat = new CANNON.Material('floor');
    this.wallPhysMat = new CANNON.Material('wall');

    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.dicePhysMat, this.floorPhysMat, {
        friction: 0.32,
        restitution: 0.42,
      })
    );
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.dicePhysMat, this.wallPhysMat, {
        friction: 0.12,
        restitution: 0.58,
      })
    );
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.dicePhysMat, this.dicePhysMat, {
        friction: 0.22,
        restitution: 0.46,
      })
    );

    // 地面
    const floorBody = new CANNON.Body({
      mass: 0,
      material: this.floorPhysMat,
      shape: new CANNON.Plane(),
    });
    floorBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.world.addBody(floorBody);

    // 四周物理围墙（与木框内侧重合）
    const hw = this.trayHalfW - 0.35;
    const hd = this.trayHalfD - 0.35;
    const wallConfigs = [
      { pos: [0, 0, -hd], rot: [0, 0, 0] },
      { pos: [0, 0, hd], rot: [0, Math.PI, 0] },
      { pos: [-hw, 0, 0], rot: [0, Math.PI / 2, 0] },
      { pos: [hw, 0, 0], rot: [0, -Math.PI / 2, 0] },
    ];
    for (const cfg of wallConfigs) {
      const wall = new CANNON.Body({
        mass: 0,
        material: this.wallPhysMat,
        shape: new CANNON.Plane(),
      });
      wall.position.set(...cfg.pos);
      wall.quaternion.setFromEuler(...cfg.rot);
      this.world.addBody(wall);
    }
  }

  _buildTray() {
    // 绒布纹理
    const feltCanvas = document.createElement('canvas');
    feltCanvas.width = 512;
    feltCanvas.height = 512;
    const ctx = feltCanvas.getContext('2d');
    const grad = ctx.createRadialGradient(256, 256, 30, 256, 256, 340);
    grad.addColorStop(0, '#184237');
    grad.addColorStop(1, '#0d2620');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);

    // 细微绒面颗粒
    for (let i = 0; i < 6500; i++) {
      const x = Math.random() * 512;
      const y = Math.random() * 512;
      ctx.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.05)';
      ctx.fillRect(x, y, 2, 2);
    }

    // 淡金色桌面几何纹饰
    ctx.strokeStyle = 'rgba(230, 195, 122, 0.16)';
    ctx.lineWidth = 2;
    ctx.strokeRect(24, 24, 464, 464);
    ctx.beginPath();
    ctx.arc(256, 256, 118, 0, Math.PI * 2);
    ctx.stroke();

    const feltTex = new THREE.CanvasTexture(feltCanvas);
    feltTex.colorSpace = THREE.SRGBColorSpace;

    const feltGeo = new THREE.PlaneGeometry(this.trayHalfW * 2, this.trayHalfD * 2);
    const feltMat = new THREE.MeshStandardMaterial({
      map: feltTex,
      roughness: 0.92,
      metalness: 0.02,
    });
    const feltMesh = new THREE.Mesh(feltGeo, feltMat);
    feltMesh.rotation.x = -Math.PI / 2;
    feltMesh.receiveShadow = true;
    this.scene.add(feltMesh);

    // 胡桃木四边框
    const woodMat = new THREE.MeshStandardMaterial({
      color: 0x3b2416,
      roughness: 0.55,
      metalness: 0.08,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xc9a35a,
      roughness: 0.35,
      metalness: 0.65,
    });

    const wallH = 1.05;
    const thick = 0.72;
    const fullW = this.trayHalfW * 2 + thick * 2;
    const fullD = this.trayHalfD * 2;

    const borders = [
      { size: [fullW, wallH, thick], pos: [0, wallH / 2 - 0.05, -this.trayHalfD - thick / 2] },
      { size: [fullW, wallH, thick], pos: [0, wallH / 2 - 0.05, this.trayHalfD + thick / 2] },
      { size: [thick, wallH, fullD], pos: [-this.trayHalfW - thick / 2, wallH / 2 - 0.05, 0] },
      { size: [thick, wallH, fullD], pos: [this.trayHalfW + thick / 2, wallH / 2 - 0.05, 0] },
    ];

    for (const b of borders) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...b.size), woodMat);
      mesh.position.set(...b.pos);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    }

    // 四个黄铜护角
    const corners = [
      [-this.trayHalfW - thick / 2, -this.trayHalfD - thick / 2],
      [this.trayHalfW + thick / 2, -this.trayHalfD - thick / 2],
      [-this.trayHalfW - thick / 2, this.trayHalfD + thick / 2],
      [this.trayHalfW + thick / 2, this.trayHalfD + thick / 2],
    ];
    for (const [cx, cz] of corners) {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(thick + 0.08, wallH + 0.06, thick + 0.08), brassMat);
      cap.position.set(cx, wallH / 2 - 0.04, cz);
      cap.castShadow = true;
      this.scene.add(cap);
    }
  }

  _bindResize() {
    window.addEventListener('resize', () => {
      const w = this.canvas.clientWidth || window.innerWidth;
      const h = this.canvas.clientHeight || window.innerHeight;
      this.camera.aspect = w / h;
      this._updateCameraForAspect(w / h);
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
    });
  }

  setTheme(themeKey) {
    this.theme = themeKey;
    for (const die of this.activeDice) {
      die.mesh.material = buildDiceMaterials(die.kind, this.theme);
    }
  }

  clearDice() {
    for (const die of this.activeDice) {
      this.scene.remove(die.mesh);
      this.world.removeBody(die.body);
    }
    this.activeDice = [];
    this.isRolling = false;
  }

  /**
   * 投掷一组骰子
   * @param {Array<{kind: string, groupId: number, role?: string}>} diceRequests
   * @param {{dx?: number, dz?: number, power?: number}} throwVector
   * @param {(results: Array) => void} onSettled
   * @param {Array|null} customInitialStates 可选：复现发起者的初始位置/速度/角速度
   * @returns {Array} 本次生成的初始物理状态数组
   */
  roll(diceRequests, throwVector = null, onSettled = null, customInitialStates = null) {
    this.clearDice();
    if (!diceRequests.length) return [];

    this.onSettled = onSettled;
    this.isRolling = true;
    this.rollStartTime = performance.now();
    this.stableSince = 0;

    soundEngine.playRollStart();

    // 默认从右侧偏下往左上方斜抛；如果用户拖拽则按拖拽方向甩出
    const dirX = throwVector ? throwVector.dx : -0.88 + (Math.random() - 0.5) * 0.25;
    const dirZ = throwVector ? throwVector.dz : -0.35 + (Math.random() - 0.5) * 0.45;
    const power = throwVector ? throwVector.power : 1.0;

    const total = diceRequests.length;
    const cols = Math.ceil(Math.sqrt(total));
    const generatedStates = [];

    diceRequests.forEach((req, index) => {
      const spec = getDiceSpec(req.kind);
      const materials = buildDiceMaterials(req.kind, this.theme);
      const mesh = new THREE.Mesh(spec.geometry, materials);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);

      const body = new CANNON.Body({
        mass: 1.4,
        shape: spec.shape,
        material: this.dicePhysMat,
        linearDamping: 0.14,
        angularDamping: 0.16,
        sleepSpeedLimit: 0.18,
        sleepTimeLimit: 0.35,
      });

      const preset = Array.isArray(customInitialStates) ? customInitialStates[index] : null;
      let posArr;
      let quatArr;
      let velArr;
      let angVelArr;

      if (preset && preset.pos && preset.quat && preset.vel && preset.angVel) {
        posArr = preset.pos;
        quatArr = preset.quat;
        velArr = preset.vel;
        angVelArr = preset.angVel;
      } else {
        // 起始点按网格微错开，避免初始重叠爆炸
        const row = Math.floor(index / cols);
        const col = index % cols;
        const offsetX = (col - (cols - 1) / 2) * 1.95;
        const offsetZ = (row - (Math.ceil(total / cols) - 1) / 2) * 1.95;

        const startAnchorX = throwVector ? -dirX * 3.5 : 4.2;
        const startAnchorZ = throwVector ? -dirZ * 2.2 : 1.8;

        posArr = [
          THREE.MathUtils.clamp(startAnchorX + offsetX * 0.7, -this.trayHalfW + 1.5, this.trayHalfW - 1.5),
          4.2 + (index % 3) * 0.75 + Math.random() * 0.6,
          THREE.MathUtils.clamp(startAnchorZ + offsetZ * 0.7, -this.trayHalfD + 1.5, this.trayHalfD - 1.5),
        ];

        const q = new CANNON.Quaternion();
        q.setFromEuler(
          Math.random() * Math.PI * 2,
          Math.random() * Math.PI * 2,
          Math.random() * Math.PI * 2
        );
        quatArr = [q.x, q.y, q.z, q.w];

        const speed = (7.2 + Math.random() * 3.4) * power;
        velArr = [
          dirX * speed + (Math.random() - 0.5) * 3.0,
          1.8 + Math.random() * 2.0,
          dirZ * speed + (Math.random() - 0.5) * 3.0,
        ];
        angVelArr = [
          (Math.random() - 0.5) * 22,
          (Math.random() - 0.5) * 22,
          (Math.random() - 0.5) * 22,
        ];
      }

      body.position.set(posArr[0], posArr[1], posArr[2]);
      body.quaternion.set(quatArr[0], quatArr[1], quatArr[2], quatArr[3]);
      body.velocity.set(velArr[0], velArr[1], velArr[2]);
      body.angularVelocity.set(angVelArr[0], angVelArr[1], angVelArr[2]);

      generatedStates.push({
        pos: posArr.map((n) => Number(n.toFixed(3))),
        quat: quatArr.map((n) => Number(n.toFixed(4))),
        vel: velArr.map((n) => Number(n.toFixed(3))),
        angVel: angVelArr.map((n) => Number(n.toFixed(3))),
      });

      body.addEventListener('collide', (e) => {
        const impact = Math.abs(e.contact.getImpactVelocityAlongNormal());
        soundEngine.playCollision(impact);
      });

      this.world.addBody(body);

      mesh.position.copy(body.position);
      mesh.quaternion.copy(body.quaternion);

      this.activeDice.push({
        kind: req.kind,
        groupId: req.groupId,
        role: req.role || null,
        mesh,
        body,
        snapAnim: null,
      });
    });

    return generatedStates;
  }

  /**
   * 队友收到发起者的权威最终姿态后，丝滑校准每颗 3D 骰子的落点与朝上面
   */
  syncFinalTransforms(transforms, fallbackRequests = null) {
    if (!Array.isArray(transforms) || !transforms.length) return;

    // 若本地尚未创建对应数量的骰子（例如刚进房或漏了 roll_start），按请求补建
    if (this.activeDice.length !== transforms.length && Array.isArray(fallbackRequests) && fallbackRequests.length === transforms.length) {
      this.clearDice();
      fallbackRequests.forEach((req, idx) => {
        const t = transforms[idx];
        const spec = getDiceSpec(req.kind);
        const materials = buildDiceMaterials(req.kind, this.theme);
        const mesh = new THREE.Mesh(spec.geometry, materials);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.position.set(t.pos[0], t.pos[1], t.pos[2]);
        mesh.quaternion.set(t.quat[0], t.quat[1], t.quat[2], t.quat[3]);
        this.scene.add(mesh);

        const body = new CANNON.Body({ mass: 0, shape: spec.shape });
        body.position.set(t.pos[0], t.pos[1], t.pos[2]);
        body.quaternion.set(t.quat[0], t.quat[1], t.quat[2], t.quat[3]);
        this.world.addBody(body);

        this.activeDice.push({
          kind: req.kind,
          groupId: req.groupId,
          role: req.role || null,
          mesh,
          body,
          snapAnim: null,
        });
      });
      this.isRolling = false;
      return;
    }

    if (this.activeDice.length !== transforms.length) return;

    this.isRolling = false;
    this.onSettled = null;
    const now = performance.now();

    this.activeDice.forEach((die, idx) => {
      const t = transforms[idx];
      if (!t || !t.pos || !t.quat) return;

      // 冻结本地物理体，避免继续漂移
      die.body.type = CANNON.Body.STATIC;
      die.body.mass = 0;
      die.body.updateMassProperties();
      die.body.velocity.setZero();
      die.body.angularVelocity.setZero();
      die.body.position.set(t.pos[0], t.pos[1], t.pos[2]);
      die.body.quaternion.set(t.quat[0], t.quat[1], t.quat[2], t.quat[3]);

      die.snapAnim = {
        fromPos: die.mesh.position.clone(),
        fromQuat: die.mesh.quaternion.clone(),
        toPos: new THREE.Vector3(t.pos[0], t.pos[1], t.pos[2]),
        toQuat: new THREE.Quaternion(t.quat[0], t.quat[1], t.quat[2], t.quat[3]),
        startTime: now,
        duration: 280,
      };
    });
  }

  _checkSettled(now) {
    if (!this.isRolling || !this.activeDice.length) return;

    const elapsed = now - this.rollStartTime;
    if (elapsed < 480) return;

    let allSlow = true;
    for (const die of this.activeDice) {
      const v = die.body.velocity.length();
      const w = die.body.angularVelocity.length();
      if (v > 0.14 || w > 0.2) {
        allSlow = false;
        break;
      }
    }

    if (allSlow) {
      if (!this.stableSince) {
        this.stableSince = now;
      } else if (now - this.stableSince > 260) {
        this._finishRoll();
      }
    } else {
      this.stableSince = 0;
      // 4.5 秒安全兜底，防止极端边角慢速抖动
      if (elapsed > 4500) {
        this._finishRoll();
      }
    }
  }

  _finishRoll() {
    this.isRolling = false;
    const results = this.activeDice.map((die) => {
      const rawVal = readDieValue(die.kind, die.mesh.quaternion);
      return {
        kind: die.kind,
        groupId: die.groupId,
        role: die.role,
        rawVal,
        finalTransform: {
          pos: [
            Number(die.mesh.position.x.toFixed(3)),
            Number(die.mesh.position.y.toFixed(3)),
            Number(die.mesh.position.z.toFixed(3)),
          ],
          quat: [
            Number(die.mesh.quaternion.x.toFixed(4)),
            Number(die.mesh.quaternion.y.toFixed(4)),
            Number(die.mesh.quaternion.z.toFixed(4)),
            Number(die.mesh.quaternion.w.toFixed(4)),
          ],
        },
      };
    });

    if (typeof this.onSettled === 'function') {
      const cb = this.onSettled;
      this.onSettled = null;
      cb(results);
    }
  }

  _loop(now) {
    requestAnimationFrame(this._loop);

    const dt = Math.min((now - this.lastFrameTime) / 1000, 0.05);
    this.lastFrameTime = now;

    this.world.step(1 / 60, dt, 4);

    for (const die of this.activeDice) {
      if (die.snapAnim) {
        const elapsed = now - die.snapAnim.startTime;
        const t = Math.min(1, elapsed / die.snapAnim.duration);
        const eased = 1 - Math.pow(1 - t, 3);
        die.mesh.position.lerpVectors(die.snapAnim.fromPos, die.snapAnim.toPos, eased);
        die.mesh.quaternion.slerpQuaternions(die.snapAnim.fromQuat, die.snapAnim.toQuat, eased);
        if (t >= 1) die.snapAnim = null;
      } else {
        die.mesh.position.copy(die.body.position);
        die.mesh.quaternion.copy(die.body.quaternion);
      }
    }

    this._checkSettled(now);
    this.renderer.render(this.scene, this.camera);
  }
}
