/* 样片的画面：找人物所在的位置、给没有封面的世界生成一张「还没对上焦」的镜头。 */
import { getAvatarUrl } from '../../../../core/utils/avatar.js';
import { extractAccentColorFromImageSrc } from '../../../../core/utils/extractAccentColor.js';
import { between, clamp, hashString, seededRandom } from '../../../../core/utils/seededRandom.js';

const CENTER = 0.5;
const SAMPLE = { width: 64, height: 40 };

function skinAt(data, i) {
  const r = data[i];
  const g = data[i + 1];
  const b = data[i + 2];
  return r > 95 && r > g && g >= b * 0.84 && r - b > 6 && r - b < 125;
}

// 明暗变化：脸和头发的边缘多，天空和雾是平的
function contrastAt(data, i, width) {
  const light = (at) => data[at] + data[at + 1] + data[at + 2];
  return Math.abs(light(i) - light(i + 4)) + Math.abs(light(i) - light(i + width * 4));
}

// 累加表：任意矩形内的和只查四个点
function sumTable(values, width) {
  const table = new Float64Array(values.length);
  values.forEach((value, i) => {
    const left = i % width ? table[i - 1] : 0;
    const up = i >= width ? table[i - width] : 0;
    const corner = i % width && i >= width ? table[i - width - 1] : 0;
    table[i] = value + left + up - corner;
  });
  return (i, reach) => table[i + reach * width + reach] - table[i + reach * width - reach]
    - table[i - reach * width + reach] + table[i - reach * width - reach];
}

/**
 * 猜人物的横向位置（0 到 1）；猜不出就取正中。只看画面上部，避开地面和道具。
 * 肤色与明暗变化要在同一小片里同时出现才算数，单有晚霞或单有招牌都不算；越靠近正中越可信。
 */
export function focusFromPixels(data, { width, height } = SAMPLE) {
  const reach = 4;
  const cells = Array.from({ length: width * (height - 1) }, (_, i) => i);
  const skin = sumTable(cells.map((i) => (skinAt(data, i * 4) ? 1 : 0)), width);
  const contrast = sumTable(cells.map((i) => contrastAt(data, i * 4, width)), width);
  let best = { score: 0, x: CENTER };
  for (let i = reach * width; i < width * height * 0.5; i += 1) {
    const column = i % width;
    if (column < reach || column >= width - reach) continue;
    const x = (column + 0.5) / width;
    const score = Math.min(skin(i, reach), 30) * contrast(i, reach) * Math.exp(-((x - CENTER) ** 2) / 0.08);
    if (score > best.score) best = { score, x };
  }
  return best.x;
}

async function findFocus(src) {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = Object.assign(document.createElement('canvas'), SAMPLE);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0, SAMPLE.width, SAMPLE.height);
  return focusFromPixels(context.getImageData(0, 0, SAMPLE.width, SAMPLE.height).data);
}

function glow(context, x, y, radius, color, alpha) {
  const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, `hsl(${color} / ${alpha})`);
  gradient.addColorStop(1, `hsl(${color} / 0)`);
  context.fillStyle = gradient;
  context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function lamp(context, x, y, radius, color, alpha) {
  const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, `hsl(${color} / ${alpha * 0.7})`);
  gradient.addColorStop(0.82, `hsl(${color} / ${alpha})`);
  gradient.addColorStop(1, `hsl(${color} / 0)`);
  context.fillStyle = gradient;
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fill();
}

const softCache = new Map();

/** 没有封面的世界：同一个名字永远得到同一片失焦的灯火。 */
function softFocusShot(name) {
  if (softCache.has(name)) return softCache.get(name);
  const width = 1280;
  const height = 800;
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const context = canvas.getContext('2d');
  const rand = seededRandom(hashString(`${name}#film`));
  const hue = Math.floor(rand() * 360);
  const accent = `hsl(${hue} 34% 66%)`;
  if (!context) return { src: null, accent, focus: CENTER };

  const base = context.createLinearGradient(0, 0, 0, height);
  base.addColorStop(0, `hsl(${hue} 26% 7%)`);
  base.addColorStop(0.55, `hsl(${hue} 26% 12%)`);
  base.addColorStop(1, `hsl(${hue} 26% 4%)`);
  context.fillStyle = base;
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = 'lighter';
  const horizon = between(rand, 0.4, 0.52) * height;
  const source = between(rand, 0.55, 0.8) * width;
  glow(context, source, horizon, 560, `${hue} 34% 36%`, 0.5);
  glow(context, source - 420, horizon + 60, 460, '32 45% 30%', 0.4);
  const tones = [`${hue} 40% 64%`, '34 66% 64%', '24 58% 58%'];
  for (let i = 0; i < 46; i += 1) {
    const depth = rand();
    lamp(
      context,
      source + (rand() + rand() - 1) * width * 0.62,
      horizon + (rand() - 0.5) * 90 + depth * depth * 190,
      12 + depth * depth * 74,
      tones[Math.floor(rand() * tones.length)],
      between(rand, 0.1, 0.34) * (1 - depth * 0.55),
    );
  }
  const shot = { src: canvas.toDataURL('image/jpeg', 0.86), accent, focus: CENTER };
  softCache.set(name, shot);
  return shot;
}

/** 一个世界的画面：src、取自画面的颜色、人物位置。 */
export async function loadShot(world) {
  const src = getAvatarUrl(world.cover_path);
  if (!src) return softFocusShot(world.name);
  const [accent, focus] = await Promise.all([extractAccentColorFromImageSrc(src), findFocus(src).catch(() => null)]);
  return focus === null ? softFocusShot(world.name) : { src, accent, focus };
}

/** 画框收成一栏时，画面要横移多少像素才能让人物留在栏中央；不露出画面边缘。 */
export function panFor(focus, viewport, column) {
  return clamp(column / 2 - focus * viewport, column - viewport, 0);
}
