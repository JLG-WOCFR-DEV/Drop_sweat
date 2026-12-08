/** Maillages de test sans dépendance (pour les tests unitaires et le banc). */
export interface RawMesh { positions: Float32Array; indices: Uint32Array; uvs?: Float32Array }

/** Cube de côté 1 à 24 sommets (faces séparées, comme un maillage avec coutures UV). */
export function cube24(): RawMesh {
  const P: number[] = [], I: number[] = [];
  const faces = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
  ];
  for (const [n, u, v] of faces) {
    const b = P.length / 3;
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      for (let a = 0; a < 3; a++) P.push(0.5 * (n[a] + su * u[a] + sv * v[a]));
    }
    I.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
}

export function icosphere(radius: number, subdiv: number): RawMesh {
  const t = (1 + Math.sqrt(5)) / 2;
  let V: number[][] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let F: number[][] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const norm = (v: number[]) => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  V = V.map(norm);
  for (let s = 0; s < subdiv; s++) {
    const mid = new Map<string, number>();
    const m = (a: number, b: number) => {
      const k = a < b ? `${a},${b}` : `${b},${a}`;
      let i = mid.get(k);
      if (i === undefined) { i = V.length; V.push(norm([(V[a][0] + V[b][0]) / 2, (V[a][1] + V[b][1]) / 2, (V[a][2] + V[b][2]) / 2])); mid.set(k, i); }
      return i;
    };
    const NF: number[][] = [];
    for (const [a, b, c] of F) { const ab = m(a, b), bc = m(b, c), ca = m(c, a); NF.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    F = NF;
  }
  return { positions: Float32Array.from(V.flat().map((x) => x * radius)), indices: Uint32Array.from(F.flat()) };
}

/** Grille plane dans le plan XY (normale +z), centrée, n×n cases, triangulation alternée possible. */
export function grid(size: number, n: number, alternate = false): RawMesh {
  const P: number[] = [], I: number[] = [], U: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { P.push((i / n - 0.5) * size, (j / n - 0.5) * size, 0); U.push(i / n, j / n); }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
    if (alternate && (i + j) % 2) I.push(a, b, c, b, d, c); else I.push(a, b, d, a, d, c);
  }
  return { positions: Float32Array.from(P), indices: Uint32Array.from(I), uvs: Float32Array.from(U) };
}

/** Sphère UV (avec couture et pôles dupliqués, comme SphereGeometry). */
export function uvSphere(radius: number, ws: number, hs: number): RawMesh {
  const P: number[] = [], I: number[] = [], U: number[] = [];
  for (let y = 0; y <= hs; y++) for (let x = 0; x <= ws; x++) {
    const u = x / ws, v = y / hs;
    P.push(-radius * Math.cos(u * 2 * Math.PI) * Math.sin(v * Math.PI), radius * Math.cos(v * Math.PI), radius * Math.sin(u * 2 * Math.PI) * Math.sin(v * Math.PI));
    U.push(u, 1 - v);
  }
  for (let y = 0; y < hs; y++) for (let x = 0; x < ws; x++) {
    const a = y * (ws + 1) + x + 1, b = y * (ws + 1) + x, c = (y + 1) * (ws + 1) + x, d = (y + 1) * (ws + 1) + x + 1;
    if (y !== 0) I.push(a, b, d);
    if (y !== hs - 1) I.push(b, c, d);
  }
  return { positions: Float32Array.from(P), indices: Uint32Array.from(I), uvs: Float32Array.from(U) };
}
