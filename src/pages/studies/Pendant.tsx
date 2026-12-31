import { useMemo } from 'react';
import { Shape } from 'three';

export default function Pendant({ kind }: { kind: 'star' | 'heart' }) {
  const shape = useMemo(() => {
    const outline = new Shape();
    if (kind === 'heart') {
      outline.moveTo(0, 0.056);
      outline.bezierCurveTo(-0.091, 0.167, -0.217, 0.044, 0, -0.11);
      outline.bezierCurveTo(0.217, 0.044, 0.091, 0.167, 0, 0.056);
    } else {
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? 0.061 : 0.139;
        const a = (i * Math.PI) / 5;
        const x = r * Math.sin(a),
          y = r * Math.cos(a);
        if (!i) outline.moveTo(x, y);
        else outline.lineTo(x, y);
      }
    }
    outline.closePath();
    return outline;
  }, [kind]);
  const rim = { depth: 0.028, bevelSize: 0.012, bevelThickness: 0.009, bevelSegments: 3 };
  return (
    <group name="Pendant">
      <mesh position-y={-0.052}>
        <torusGeometry args={[0.061, 0.014, 8, 28]} />
        <meshStandardMaterial color="#f6bc60" metalness={0.95} roughness={0.2} />
      </mesh>
      <mesh position-y={-0.202}>
        <extrudeGeometry args={[shape, rim]} />
        <meshStandardMaterial color="#ffcc68" metalness={0.87} roughness={0.24} />
      </mesh>
      {kind === 'heart' && (
        <mesh scale={0.8} position={[0, -0.202, 0.034]}>
          <extrudeGeometry args={[shape, rim]} />
          <meshStandardMaterial color="#c9032d" metalness={0.36} roughness={0.15} />
        </mesh>
      )}
    </group>
  );
}
