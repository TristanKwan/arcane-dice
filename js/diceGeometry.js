import * as THREE from 'three';
import * as CANNON from 'cannon-es';

export const DICE_THEMES = {
  obsidian: {
    name: '黑曜石金',
    faceBg: '#17191f',
    faceBgAlt: '#232732',
    border: '#d8b468',
    text: '#f5d98e',
    critMax: '#ffe37a',
    critMin: '#ff6666',
    roughness: 0.28,
    metalness: 0.25,
  },
  mithril: {
    name: '秘银蓝晶',
    faceBg: '#152b4f',
    faceBgAlt: '#1f4276',
    border: '#9fd0ff',
    text: '#ebf6ff',
    critMax: '#ffe588',
    critMin: '#ff7d7d',
    roughness: 0.22,
    metalness: 0.35,
  },
  crimson: {
    name: '绯红龙血',
    faceBg: '#530e19',
    faceBgAlt: '#771725',
    border: '#e5b35e',
    text: '#fde3a8',
    critMax: '#fff0a6',
    critMin: '#ff9696',
    roughness: 0.26,
    metalness: 0.22,
  },
  ivory: {
    name: '羊皮象牙',
    faceBg: '#efe5ce',
    faceBgAlt: '#dfd1b1',
    border: '#7d623e',
    text: '#221c15',
    critMax: '#b87409',
    critMin: '#b52424',
    roughness: 0.42,
    metalness: 0.05,
  },
};

const materialCache = new Map();

function createFaceTexture(label, themeKey, options = {}) {
  const {
    sides = 6,
    isD4 = false,
    d4Corners = null,
    isCritMax = false,
    isCritMin = false,
  } = options;

  const theme = DICE_THEMES[themeKey] || DICE_THEMES.obsidian;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // 径向渐变底纹
  const grad = ctx.createRadialGradient(size * 0.45, size * 0.4, size * 0.08, size * 0.5, size * 0.5, size * 0.65);
  grad.addColorStop(0, theme.faceBgAlt);
  grad.addColorStop(1, theme.faceBg);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // 细边框高光圈
  ctx.strokeStyle = theme.border;
  ctx.globalAlpha = 0.28;
  ctx.lineWidth = 8;
  ctx.strokeRect(10, 10, size - 20, size - 20);
  ctx.globalAlpha = 1;

  if (isD4 && d4Corners) {
    // D4 在每个三角形面的 3 个顶角处标数字，让朝上的顶点 3 个面都显示同一数字
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = theme.text;
    ctx.font = 'bold 54px "Segoe UI", "Inter", sans-serif';

    for (const corner of d4Corners) {
      const cx = corner.u * size;
      const cy = (1 - corner.v) * size;
      // 向中心(128,128)内缩一定比例，避免贴边裁切
      const px = cx * 0.64 + size * 0.5 * 0.36;
      const py = cy * 0.64 + size * 0.5 * 0.36;
      const angle = Math.atan2(size * 0.5 - cy, size * 0.5 - cx) - Math.PI / 2;

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(angle);
      ctx.fillText(String(corner.value), 0, 0);
      ctx.restore();
    }
  } else {
    const str = String(label);
    const fontSize =
      sides >= 20 ? 78 :
      sides === 12 ? 84 :
      sides === 10 ? (str.length > 1 ? 74 : 88) :
      sides === 8 ? 90 : 108;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${fontSize}px "Segoe UI", "Inter", sans-serif`;

    let fillColor = theme.text;
    if (isCritMax) fillColor = theme.critMax;
    if (isCritMin) fillColor = theme.critMin;

    // 轻微阴影增强立体雕刻感
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = fillColor;

    const textY = sides === 10 ? size * 0.54 : size * 0.52;
    ctx.fillText(str, size * 0.5, textY);

    // 6 和 9 下方加短横线区分
    if (str === '6' || str === '9') {
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.fillRect(size * 0.5 - fontSize * 0.24, textY + fontSize * 0.42, fontSize * 0.48, 6);
    }

    // D20 大成功加星辉点缀
    if (isCritMax && sides === 20) {
      ctx.shadowBlur = 10;
      ctx.shadowColor = theme.critMax;
      ctx.strokeStyle = theme.critMax;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(size * 0.5, textY, fontSize * 0.72, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function getFaceMaterial(cacheKey, label, themeKey, options) {
  if (materialCache.has(cacheKey)) {
    return materialCache.get(cacheKey);
  }
  const theme = DICE_THEMES[themeKey] || DICE_THEMES.obsidian;
  const map = createFaceTexture(label, themeKey, options);
  const mat = new THREE.MeshStandardMaterial({
    map,
    roughness: theme.roughness,
    metalness: theme.metalness,
  });
  materialCache.set(cacheKey, mat);
  return mat;
}

/**
 * 通用多面体构建：确保渲染几何体与 CANNON.ConvexPolyhedron 100% 严格外向法线对齐
 */
function buildPolyhedronData(rawVertices, rawFaces, faceValues, radius, options = {}) {
  const { isD10 = false, isD4 = false, d4VertexValues = null } = options;

  // 归一化到指定外接球半径
  const vertices = rawVertices.map((v) => v.clone().normalize().multiplyScalar(radius));

  const faces = rawFaces.map((faceIdx) => {
    const idx = [...faceIdx];
    const center = new THREE.Vector3();
    for (const i of idx) center.add(vertices[i]);
    center.divideScalar(idx.length);

    const e1 = vertices[idx[1]].clone().sub(vertices[idx[0]]);
    const e2 = vertices[idx[2]].clone().sub(vertices[idx[0]]);
    const normal = e1.cross(e2);
    if (normal.dot(center) < 0) {
      idx.reverse();
    }
    return idx;
  });

  const positions = [];
  const normals = [];
  const uvs = [];
  const faceNormals = [];
  const d4FaceCornerUVs = [];

  const geometry = new THREE.BufferGeometry();
  let vertexCursor = 0;

  faces.forEach((face, faceIndex) => {
    const center = new THREE.Vector3();
    for (const i of face) center.add(vertices[i]);
    center.divideScalar(face.length);

    const e1 = vertices[face[1]].clone().sub(vertices[face[0]]);
    const e2 = vertices[face[2]].clone().sub(vertices[face[0]]);
    const normal = e1.cross(e2).normalize();
    faceNormals.push(normal.clone());

    // 构造面内正交 UV 基底
    let upRef;
    if (isD10) {
      // D10 以极点(face[0])方向作为“上”
      upRef = vertices[face[0]].clone().sub(center);
    } else if (Math.abs(normal.y) < 0.92) {
      upRef = new THREE.Vector3(0, 1, 0);
    } else {
      upRef = new THREE.Vector3(0, 0, -1);
    }

    const trueUp = upRef.clone().addScaledVector(normal, -upRef.dot(normal)).normalize();
    const right = new THREE.Vector3().crossVectors(trueUp, normal).normalize();

    // 计算每个顶点在面内局部坐标及最大半径
    const localCoords = face.map((vi) => {
      const rel = vertices[vi].clone().sub(center);
      return {
        vi,
        x: rel.dot(right),
        y: rel.dot(trueUp),
      };
    });

    let maxExtent = 0.001;
    for (const c of localCoords) {
      maxExtent = Math.max(maxExtent, Math.hypot(c.x, c.y));
    }
    const uvScale = 0.43 / maxExtent;

    const faceUVs = localCoords.map((c) => ({
      vi: c.vi,
      u: 0.5 + c.x * uvScale,
      v: 0.5 + c.y * uvScale,
    }));

    if (isD4 && d4VertexValues) {
      d4FaceCornerUVs.push(
        faceUVs.map((item) => ({
          u: item.u,
          v: item.v,
          value: d4VertexValues[item.vi],
        }))
      );
    }

    // 扇形三角剖分
    const triCount = face.length - 2;
    for (let t = 0; t < triCount; t++) {
      const tri = [0, t + 1, t + 2];
      for (const localIdx of tri) {
        const v = vertices[face[localIdx]];
        positions.push(v.x, v.y, v.z);
        normals.push(normal.x, normal.y, normal.z);
        uvs.push(faceUVs[localIdx].u, faceUVs[localIdx].v);
      }
    }

    const vertCount = triCount * 3;
    geometry.addGroup(vertexCursor, vertCount, faceIndex);
    vertexCursor += vertCount;
  });

  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));

  // 物理碰撞体
  const cannonVerts = vertices.map((v) => new CANNON.Vec3(v.x, v.y, v.z));
  const shape = new CANNON.ConvexPolyhedron({
    vertices: cannonVerts,
    faces,
  });

  return {
    geometry,
    shape,
    faceNormals,
    faceValues,
    d4FaceCornerUVs,
  };
}

// ---------- 7 种跑团标准几何定义 ----------

function createD4Spec() {
  const vertices = [
    new THREE.Vector3(1, 1, 1),
    new THREE.Vector3(1, -1, -1),
    new THREE.Vector3(-1, 1, -1),
    new THREE.Vector3(-1, -1, 1),
  ];
  // 4 个顶点依次对应点数 1, 2, 3, 4
  const d4VertexValues = [1, 2, 3, 4];
  // 每个面由其余 3 个顶点构成，该面贴地时对应的点数就是对面顶点值
  const faces = [
    [1, 2, 3], // 对面顶点 0 -> 点数 1
    [0, 3, 2], // 对面顶点 1 -> 点数 2
    [0, 1, 3], // 对面顶点 2 -> 点数 3
    [0, 2, 1], // 对面顶点 3 -> 点数 4
  ];
  const faceValues = [1, 2, 3, 4];
  return buildPolyhedronData(vertices, faces, faceValues, 1.15, {
    isD4: true,
    d4VertexValues,
  });
}

function createD6Spec() {
  const vertices = [
    new THREE.Vector3(-1, -1, -1),
    new THREE.Vector3(1, -1, -1),
    new THREE.Vector3(1, 1, -1),
    new THREE.Vector3(-1, 1, -1),
    new THREE.Vector3(-1, -1, 1),
    new THREE.Vector3(1, -1, 1),
    new THREE.Vector3(1, 1, 1),
    new THREE.Vector3(-1, 1, 1),
  ];
  // 对面和为 7: 1-6, 2-5, 3-4
  const faces = [
    [4, 5, 6, 7], // +Z -> 1
    [1, 0, 3, 2], // -Z -> 6
    [3, 7, 6, 2], // +Y -> 2
    [0, 1, 5, 4], // -Y -> 5
    [5, 1, 2, 6], // +X -> 3
    [0, 4, 7, 3], // -X -> 4
  ];
  const faceValues = [1, 6, 2, 5, 3, 4];
  return buildPolyhedronData(vertices, faces, faceValues, 1.05);
}

function createD8Spec() {
  const vertices = [
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(0, -1, 0),
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, 0, 1),
    new THREE.Vector3(-1, 0, 0),
    new THREE.Vector3(0, 0, -1),
  ];
  const faces = [
    [0, 3, 2],
    [0, 4, 3],
    [0, 5, 4],
    [0, 2, 5],
    [1, 2, 3],
    [1, 3, 4],
    [1, 4, 5],
    [1, 5, 2],
  ];
  const faceValues = [1, 3, 5, 7, 8, 6, 4, 2];
  return buildPolyhedronData(vertices, faces, faceValues, 1.15);
}

function createD10Spec(mode = 'single') {
  // 精确五角偏方面体，h = tan^2(18°) 保证风筝面 4 顶点严格共面
  const h = Math.pow(Math.tan(Math.PI / 10), 2);
  const vertices = [
    new THREE.Vector3(0, 1, 0),  // 0: 顶极
    new THREE.Vector3(0, -1, 0), // 1: 底极
  ];

  for (let k = 0; k < 10; k++) {
    const angle = (k * Math.PI) / 5;
    const y = (k % 2 === 0 ? 1 : -1) * h;
    vertices.push(new THREE.Vector3(Math.cos(angle), y, Math.sin(angle)));
  }

  const faces = [];
  // 上半 5 个风筝面
  for (let i = 0; i < 5; i++) {
    const a0 = 2 + (2 * i) % 10;
    const b1 = 2 + (2 * i + 1) % 10;
    const a2 = 2 + (2 * i + 2) % 10;
    faces.push([0, a2, b1, a0]);
  }
  // 下半 5 个风筝面
  for (let i = 0; i < 5; i++) {
    const b1 = 2 + (2 * i + 1) % 10;
    const a2 = 2 + (2 * i + 2) % 10;
    const b3 = 2 + (2 * i + 3) % 10;
    faces.push([1, b1, a2, b3]);
  }

  let faceValues;
  if (mode === 'tens') {
    faceValues = ['00', '20', '40', '60', '80', '90', '70', '50', '30', '10'];
  } else if (mode === 'ones') {
    faceValues = [0, 2, 4, 6, 8, 9, 7, 5, 3, 1];
  } else {
    // 单颗标准 D10：直接印 1–10
    faceValues = [10, 2, 4, 6, 8, 9, 7, 5, 3, 1];
  }

  return buildPolyhedronData(vertices, faces, faceValues, 1.18, { isD10: true });
}

function createD12Spec() {
  const phi = (1 + Math.sqrt(5)) / 2;
  const invPhi = 1 / phi;

  const vertices = [
    new THREE.Vector3(-1, -1, -1),
    new THREE.Vector3(-1, -1, 1),
    new THREE.Vector3(-1, 1, -1),
    new THREE.Vector3(-1, 1, 1),
    new THREE.Vector3(1, -1, -1),
    new THREE.Vector3(1, -1, 1),
    new THREE.Vector3(1, 1, -1),
    new THREE.Vector3(1, 1, 1),
    new THREE.Vector3(0, -invPhi, -phi),
    new THREE.Vector3(0, -invPhi, phi),
    new THREE.Vector3(0, invPhi, -phi),
    new THREE.Vector3(0, invPhi, phi),
    new THREE.Vector3(-invPhi, -phi, 0),
    new THREE.Vector3(-invPhi, phi, 0),
    new THREE.Vector3(invPhi, -phi, 0),
    new THREE.Vector3(invPhi, phi, 0),
    new THREE.Vector3(-phi, 0, -invPhi),
    new THREE.Vector3(phi, 0, -invPhi),
    new THREE.Vector3(-phi, 0, invPhi),
    new THREE.Vector3(phi, 0, invPhi),
  ];

  // 12 个面法向即正二十面体的 12 个顶点方向
  const faceDirs = [
    new THREE.Vector3(0, 1, phi),
    new THREE.Vector3(0, -1, phi),
    new THREE.Vector3(0, 1, -phi),
    new THREE.Vector3(0, -1, -phi),
    new THREE.Vector3(1, phi, 0),
    new THREE.Vector3(-1, phi, 0),
    new THREE.Vector3(1, -phi, 0),
    new THREE.Vector3(-1, -phi, 0),
    new THREE.Vector3(phi, 0, 1),
    new THREE.Vector3(-phi, 0, 1),
    new THREE.Vector3(phi, 0, -1),
    new THREE.Vector3(-phi, 0, -1),
  ].map((v) => v.normalize());

  const faces = faceDirs.map((dir) => {
    // 找点积最大的 5 个顶点
    const scored = vertices
      .map((v, idx) => ({ idx, v, dot: v.dot(dir) }))
      .sort((a, b) => b.dot - a.dot)
      .slice(0, 5);

    const refUp = Math.abs(dir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const axisX = new THREE.Vector3().crossVectors(refUp, dir).normalize();
    const axisY = new THREE.Vector3().crossVectors(dir, axisX).normalize();

    scored.sort((a, b) => {
      const angA = Math.atan2(a.v.dot(axisY), a.v.dot(axisX));
      const angB = Math.atan2(b.v.dot(axisY), b.v.dot(axisX));
      return angA - angB;
    });

    return scored.map((s) => s.idx);
  });

  const faceValues = [1, 2, 11, 12, 3, 4, 9, 10, 5, 6, 7, 8];
  return buildPolyhedronData(vertices, faces, faceValues, 1.18);
}

function createD20Spec() {
  const phi = (1 + Math.sqrt(5)) / 2;
  const vertices = [
    new THREE.Vector3(-1, phi, 0),
    new THREE.Vector3(1, phi, 0),
    new THREE.Vector3(-1, -phi, 0),
    new THREE.Vector3(1, -phi, 0),
    new THREE.Vector3(0, -1, phi),
    new THREE.Vector3(0, 1, phi),
    new THREE.Vector3(0, -1, -phi),
    new THREE.Vector3(0, 1, -phi),
    new THREE.Vector3(phi, 0, -1),
    new THREE.Vector3(phi, 0, 1),
    new THREE.Vector3(-phi, 0, -1),
    new THREE.Vector3(-phi, 0, 1),
  ];

  // 边长为 2，枚举所有 3 顶点两两距离约等于 2 的面（正好 20 个）
  const faces = [];
  const n = vertices.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (Math.abs(vertices[i].distanceTo(vertices[j]) - 2) > 0.05) continue;
      for (let k = j + 1; k < n; k++) {
        if (
          Math.abs(vertices[i].distanceTo(vertices[k]) - 2) < 0.05 &&
          Math.abs(vertices[j].distanceTo(vertices[k]) - 2) < 0.05
        ) {
          faces.push([i, j, k]);
        }
      }
    }
  }

  const faceValues = Array.from({ length: 20 }, (_, i) => i + 1);
  return buildPolyhedronData(vertices, faces, faceValues, 1.24);
}

const specCache = new Map();

export function getDiceSpec(dieKind) {
  if (specCache.has(dieKind)) return specCache.get(dieKind);
  let spec;
  switch (dieKind) {
    case 'd4':
      spec = createD4Spec();
      break;
    case 'd6':
      spec = createD6Spec();
      break;
    case 'd8':
      spec = createD8Spec();
      break;
    case 'd10':
      spec = createD10Spec('single');
      break;
    case 'd100_tens':
      spec = createD10Spec('tens');
      break;
    case 'd100_ones':
      spec = createD10Spec('ones');
      break;
    case 'd12':
      spec = createD12Spec();
      break;
    case 'd20':
      spec = createD20Spec();
      break;
    default:
      spec = createD6Spec();
  }
  specCache.set(dieKind, spec);
  return spec;
}

export function buildDiceMaterials(dieKind, themeKey) {
  const spec = getDiceSpec(dieKind);
  const sides = dieKind.startsWith('d100_') ? 10 : Number(dieKind.slice(1));

  return spec.faceValues.map((val, idx) => {
    const isD4 = dieKind === 'd4';
    const isCritMax = dieKind === 'd20' && val === 20;
    const isCritMin = dieKind === 'd20' && val === 1;
    const cacheKey = `${dieKind}|${themeKey}|${idx}|${val}`;

    return getFaceMaterial(cacheKey, val, themeKey, {
      sides,
      isD4,
      d4Corners: isD4 ? spec.d4FaceCornerUVs[idx] : null,
      isCritMax,
      isCritMin,
    });
  });
}

export function readDieValue(dieKind, quaternion) {
  const spec = getDiceSpec(dieKind);
  const worldNormal = new THREE.Vector3();

  if (dieKind === 'd4') {
    // D4 取最朝下（worldY 最小）的底面，其对面顶点即为朝上点数
    let minY = Infinity;
    let bestIdx = 0;
    for (let i = 0; i < spec.faceNormals.length; i++) {
      worldNormal.copy(spec.faceNormals[i]).applyQuaternion(quaternion);
      if (worldNormal.y < minY) {
        minY = worldNormal.y;
        bestIdx = i;
      }
    }
    return spec.faceValues[bestIdx];
  }

  let maxY = -Infinity;
  let bestIdx = 0;
  for (let i = 0; i < spec.faceNormals.length; i++) {
    worldNormal.copy(spec.faceNormals[i]).applyQuaternion(quaternion);
    if (worldNormal.y > maxY) {
      maxY = worldNormal.y;
      bestIdx = i;
    }
  }
  return spec.faceValues[bestIdx];
}
