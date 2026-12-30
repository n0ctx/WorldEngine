import { useLayoutEffect, useMemo, useRef } from 'react';
import { useMotion } from '../../core/hooks/useMotion.js';
import { dieOrientation, dieShape, faceLabels, projectFaces } from '../../core/dice/polyhedra.js';

const TAU = Math.PI * 2;
const VIEW = '-1.1 -1.1 2.2 2.2';
// 面上数字的字号（骰子外接圆半径为 1），按骰形的面有多大来定
const TEXT_SIZE = { 4: 0.62, 6: 0.8, 8: 0.5, 10: 0.44, 12: 0.5, 20: 0.34 };
const LONG_TEXT = 3;

const easeOut = (t) => 1 - (1 - t) ** 3;

/** 掷到第 t（0–1）时的姿态与位置；t 为 1 即停稳 */
function poseAt(t, faces, axis, roll) {
  const step = roll.steps ? Math.floor(t * roll.steps) / roll.steps : t;
  const rest = 1 - easeOut(t >= 1 ? 1 : step);
  const height = roll.lift * (1 - step) ** 2 * Math.abs(Math.cos(Math.PI * (roll.bounces + 0.5) * step));
  return { matrix: dieOrientation(faces, axis, rest * roll.turns * TAU), x: -roll.slide * rest, y: t >= 1 ? 0 : -height };
}

/**
 * 一颗骰子。playKey 变化时掷一次，停在 value 上；没有 playKey 或减少动态效果时直接显示结果。
 * 点数由调用方给定，这里只负责演出；怎么翻、怎么落由动效包的 traits.roll 决定。
 */
export default function RollingDie({ faces, value, size = 64, playKey = null, delay = 0, seed = 0 }) {
  const { reduced, pack } = useMotion();
  const svgRef = useRef(null);
  const labels = useMemo(() => faceLabels(faces, value), [faces, value]);
  const { generic } = dieShape(faces);
  const textSize = generic ? TEXT_SIZE[12] : TEXT_SIZE[faces];
  const roll = pack.traits.roll;

  useLayoutEffect(() => {
    const svg = svgRef.current;
    const sides = [...svg.children];
    const axis = [Math.sin(seed * 2.4) * 0.6 + 0.8, Math.cos(seed * 1.7) * 0.5 + 0.4, Math.sin(seed + 1) * 0.5];
    const draw = (t) => {
      const { matrix, x, y } = poseAt(t, faces, axis, roll);
      svg.style.translate = `${x}px ${y}px`;
      projectFaces(faces, matrix).forEach((face, i) => {
        const side = sides[i];
        side.style.display = face ? '' : 'none';
        if (!face) return;
        side.style.setProperty('--die-shade', `${face.shade * 100}%`);
        side.firstChild.setAttribute('points', face.points);
        side.lastChild.setAttribute('transform', face.text);
      });
    };
    if (reduced || playKey === null) {
      draw(1);
      return undefined;
    }
    draw(0);
    let frame;
    const startedAt = performance.now() + delay * 1000;
    const tick = (now) => {
      const t = Math.min(1, Math.max(0, (now - startedAt) / (roll.duration * 1000)));
      draw(t);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [faces, playKey, delay, seed, reduced, roll]);

  return (
    <svg ref={svgRef} className="we-die" width={size} height={size} viewBox={VIEW} aria-hidden="true">
      {labels.map((label, i) => (
        <g key={i} className="we-die__side">
          <polygon />
          <text fontSize={label.length >= LONG_TEXT ? textSize * 0.72 : textSize}>{label}</text>
        </g>
      ))}
    </svg>
  );
}
