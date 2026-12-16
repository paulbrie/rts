// Mesh coordinates to battlefield metres. Rotor pivots use the same transform
// as the aircraft. Ground dimensions refer to the forward-facing rest pose.
export const scale = {
  abrams: [9.83 / 12.20, .82, 3.66 / 4.45],
  apache: [14.6 / 13.8, 14.6 / 13.8, 14.6 / 13.8],
  blackHawk: [16.36 / 15.6, 16.36 / 15.6, 16.36 / 15.6],
  hemtt: [10.17 / 10.647, .77, 2.44 / 4.19],
  gepard: [7.68 / 9.38, .81, 3.71 / 4.84],
  paladin: [9.73 / 13.82, .72, 3.35 / 4.54],
};

export function metres(mesh, axes) {
  const v = mesh.vertices;
  for (let i = 0; i < v.length; i += 10) {
    for (let k = 0; k < 3; k++) {
      v[i+k] *= axes[k];
      v[i+3+k] /= axes[k]; // inverse transpose for nonuniform scaling
    }
    const length = Math.hypot(v[i+3], v[i+4], v[i+5]);
    for (let k = 3; k < 6; k++) v[i+k] /= length;
  }
  return mesh;
}
