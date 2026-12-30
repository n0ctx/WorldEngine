/**
 * 骰子的真实骰形：顶点加面法线定义一个凸多面体，每个面由「在该法线方向上最远的顶点」围成。
 * 只做正交投影，配合 components/dice/RollingDie.jsx 用 SVG 画，不依赖三维库。
 */

const PHI = (1 + Math.sqrt(5)) / 2;
const TAU = Math.PI * 2;
const EPSILON = 1e-6;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const normalize = (a) => a.map((value) => value / Math.hypot(...a));
const average = (points) => [0, 1, 2].map((axis) => points.reduce((sum, point) => sum + point[axis], 0) / points.length);

const signs = [1, -1];
const TETRA = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
const CUBE = signs.flatMap((x) => signs.flatMap((y) => signs.map((z) => [x, y, z])));
const OCTA = [0, 1, 2].flatMap((axis) => signs.map((sign) => [0, 1, 2].map((i) => (i === axis ? sign : 0))));
// (0, ±a, ±b) 及其轮换
const cyclic = (a, b) => signs.flatMap((s) => signs.flatMap((t) => [[0, s * a, t * b], [s * a, t * b, 0], [t * b, 0, s * a]]));
const ICOSA = cyclic(1, PHI);
const DODECA = [...CUBE, ...cyclic(PHI, 1 / PHI)];

// 十面骰是五方偏方面体：腰上十个点交替高低，面是筝形；尖端高度由「四点共面」定出
function trapezohedron() {
  const waist = 0.105;
  const cos = Math.cos(TAU / 10);
  const tip = waist * (1 + (2 * cos) / (1 - cos));
  const at = (k, radius, z) => [radius * Math.cos((k * TAU) / 10), radius * Math.sin((k * TAU) / 10), z];
  const ring = Array.from({ length: 10 }, (_, k) => k);
  return {
    vertices: [[0, 0, tip], [0, 0, -tip], ...ring.map((k) => at(k, 1, k % 2 ? waist : -waist))],
    normals: ring.map((k) => at(k, tip + waist, k % 2 ? -1 : 1)),
  };
}

const SHAPES = {
  4: { vertices: TETRA, normals: TETRA.map((v) => v.map((value) => -value)) },
  6: { vertices: CUBE, normals: OCTA },
  8: { vertices: OCTA, normals: CUBE },
  10: trapezohedron(),
  12: { vertices: DODECA, normals: ICOSA },
  20: { vertices: ICOSA, normals: DODECA },
};

/** 面数不是常见骰形时，用十二面体的骰身，只在朝前的面上写点数 */
const GENERIC_BODY = 12;

function buildFace(vertices, direction) {
  const normal = normalize(direction);
  const reach = Math.max(...vertices.map((vertex) => dot(vertex, normal)));
  const corners = vertices.filter((vertex) => reach - dot(vertex, normal) < EPSILON);
  const center = average(corners);
  // 数字的「上」：指向离中心最远的角；正方形的面指向一条边的中点
  const farthest = corners.reduce((best, corner) => (
    Math.hypot(...subtract(corner, center)) > Math.hypot(...subtract(best, center)) + EPSILON ? corner : best));
  let up = normalize(subtract(farthest, center));
  if (corners.length === 4 && vertices.length === 8) {
    up = normalize([0, 1, 2].map((axis) => up[axis] + cross(normal, up)[axis]));
  }
  const right = cross(up, normal);
  const angle = (corner) => Math.atan2(dot(subtract(corner, center), up), dot(subtract(corner, center), right));
  return { normal, center, up, right, corners: [...corners].sort((a, b) => angle(a) - angle(b)) };
}

const cache = new Map();

/** @returns {{ faces: { normal, center, up, right, corners }[], generic: boolean }} 尺寸归一到外接球半径 1 */
export function dieShape(faces) {
  const generic = !Object.hasOwn(SHAPES, faces);
  const key = generic ? GENERIC_BODY : faces;
  if (!cache.has(key)) {
    const { vertices, normals } = SHAPES[key];
    const radius = Math.max(...vertices.map((vertex) => Math.hypot(...vertex)));
    const scaled = vertices.map((vertex) => vertex.map((value) => value / radius));
    cache.set(key, normals.map((normal) => buildFace(scaled, normal)));
  }
  return { faces: cache.get(key), generic };
}

/** 第 0 面写掷出的点数，其余面写别的点数；数字太长时面上不写 */
export function faceLabels(faces, value) {
  const { faces: sides, generic } = dieShape(faces);
  if (generic) return sides.map((_, i) => (i === 0 && String(value).length <= 3 ? String(value) : ''));
  const others = Array.from({ length: faces }, (_, i) => i + 1).filter((point) => point !== value);
  return [value, ...others].map(String);
}

const multiply = (a, b) => a.map((row) => [0, 1, 2].map((col) => row[0] * b[0][col] + row[1] * b[1][col] + row[2] * b[2][col]));

function rotation([x, y, z], angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
  ];
}

// 停下时略微侧身，看得到厚度
const REST_TILT = multiply(rotation([1, 0, 0], 0.3), rotation([0, 1, 0], -0.26));

/** 第 0 面朝前、数字正立的姿态，再绕 axis 转 angle；angle 为 0 即停稳 */
export function dieOrientation(faces, axis, angle) {
  const { right, up, normal } = dieShape(faces).faces[0];
  return multiply(REST_TILT, multiply(rotation(normalize(axis), angle), [right, up, normal]));
}

const LIGHT = normalize([-0.4, 0.7, 0.6]);
const apply = (matrix, vector) => matrix.map((row) => dot(row, vector));
const round = (value) => Math.round(value * 1000) / 1000;

/** 投影成 SVG：y 轴向下。看不见的面返回 null。shade 0–1，越大越暗。 */
export function projectFaces(faces, matrix) {
  return dieShape(faces).faces.map((face) => {
    const normal = apply(matrix, face.normal);
    if (normal[2] <= 0.01) return null;
    const [cx, cy] = apply(matrix, face.center);
    const [rx, ry] = apply(matrix, face.right);
    const [ux, uy] = apply(matrix, face.up);
    return {
      points: face.corners.map((corner) => {
        const [x, y] = apply(matrix, corner);
        return `${round(x)},${round(-y)}`;
      }).join(' '),
      text: `matrix(${[rx, -ry, -ux, uy, cx, -cy].map(round).join(' ')})`,
      shade: round((1 - Math.max(0, dot(normal, LIGHT))) * 0.6),
    };
  });
}
