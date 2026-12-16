// Procedural seamless 256x256 tileable terrain textures (Grass, Dirt/Scrub, Cliff Rock, Concrete, Surface noise)
// uploaded as a WebGPU 2D Texture Array with full mipmap chain for crisp, alias-free 1x1 km hills!

const TEX_SIZE = 256;
const LAYERS = 5;

function hash2Periodic(ix, iy, period, seed) {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function tileNoise(u, v, freq, seed) {
  const x = u * freq;
  const y = v * freq;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2Periodic(ix, iy, freq, seed);
  const b = hash2Periodic(ix + 1, iy, freq, seed);
  const c = hash2Periodic(ix, iy + 1, freq, seed);
  const d = hash2Periodic(ix + 1, iy + 1, freq, seed);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

function tileFbm(u, v, baseFreq, seed, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let f = baseFreq;
  for (let o = 0; o < octaves; o++) {
    sum += tileNoise(u, v, f, seed + o * 17) * amp;
    norm += amp;
    f *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

function generateLayerPixels(layer) {
  const data = new Uint8Array(TEX_SIZE * TEX_SIZE * 4);
  for (let y = 0; y < TEX_SIZE; y++) {
    const v = y / TEX_SIZE;
    for (let x = 0; x < TEX_SIZE; x++) {
      const u = x / TEX_SIZE;
      let r = 0.5, g = 0.5, b = 0.5, rough = 0.8;

      if (layer === 0) {
        // Layer 0: Lush Highland Grass & Tactical Meadow
        const n1 = tileFbm(u, v, 8, 11, 4);
        const n2 = tileFbm(u, v, 24, 37, 3);
        const blade = tileNoise(u, v, 64, 91);
        r = 0.19 + n1 * 0.11 + (blade - 0.5) * 0.05;
        g = 0.29 + n1 * 0.14 + (n2 - 0.5) * 0.08 + (blade - 0.5) * 0.06;
        b = 0.15 + n1 * 0.07 + (n2 - 0.5) * 0.04;
        rough = 0.85;
      } else if (layer === 1) {
        // Layer 1: Dry Hillside Earth, Scrub & Gravel
        const n1 = tileFbm(u, v, 8, 101, 4);
        const pebbles = tileNoise(u, v, 48, 149);
        const clump = tileFbm(u, v, 16, 173, 3);
        r = 0.34 + n1 * 0.14 + (pebbles - 0.5) * 0.09;
        g = 0.31 + n1 * 0.12 + (clump - 0.5) * 0.07;
        b = 0.21 + n1 * 0.08 + (pebbles - 0.5) * 0.06;
        rough = 0.90;
      } else if (layer === 2) {
        // Layer 2: Striated Cliff Granite & Ridge Rock
        const warp = tileFbm(u, v, 8, 211, 3) * 0.18;
        const strata = Math.sin((v + warp) * Math.PI * 10.0) * 0.5 + 0.5;
        const grain = tileFbm(u, v, 16, 251, 4);
        const crack = Math.abs(tileNoise(u, v, 32, 277) * 2 - 1);
        const base = 0.24 + strata * 0.12 + grain * 0.16 - (1 - Math.min(1, crack * 4)) * 0.08;
        r = base * 1.02;
        g = base * 1.00;
        b = base * 0.96;
        rough = 0.82;
      } else if (layer === 3) {
        // Concrete staging pads
        const grit = tileFbm(u, v, 16, 307, 4);
        const wear = tileNoise(u, v, 64, 331);
        const seamX = Math.min(u * 4 - Math.floor(u * 4), 1 - (u * 4 - Math.floor(u * 4)));
        const seamY = Math.min(v * 4 - Math.floor(v * 4), 1 - (v * 4 - Math.floor(v * 4)));
        const seam = seamX < 0.018 || seamY < 0.018 ? -0.07 : 0.0;
        const base = 0.31 + (grit - 0.5) * 0.10 + (wear - 0.5) * 0.05 + seam;
        r = base * 0.98;
        g = base * 1.00;
        b = base * 1.04;
        rough = 0.72;
      } else {
        // Independent seamless masks for mottling, erosion and fine aggregate.
        r = tileFbm(u, v, 4, 407, 6);
        g = tileFbm(u, v, 11, 433, 5);
        b = hash2Periodic(x, y, TEX_SIZE, 457);
        rough = tileNoise(u, v, 64, 461);
      }

      const idx = (y * TEX_SIZE + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(r * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
      data[idx + 3] = Math.max(0, Math.min(255, Math.round(rough * 255)));
    }
  }
  return data;
}

function downsample2x(src, size) {
  const next = size >> 1;
  const dst = new Uint8Array(next * next * 4);
  for (let y = 0; y < next; y++) {
    for (let x = 0; x < next; x++) {
      const i00 = ((y * 2) * size + (x * 2)) * 4;
      const i10 = ((y * 2) * size + (x * 2 + 1)) * 4;
      const i01 = ((y * 2 + 1) * size + (x * 2)) * 4;
      const i11 = ((y * 2 + 1) * size + (x * 2 + 1)) * 4;
      const o = (y * next + x) * 4;
      for (let c = 0; c < 4; c++) {
        dst[o + c] = (src[i00 + c] + src[i10 + c] + src[i01 + c] + src[i11 + c] + 2) >> 2;
      }
    }
  }
  return dst;
}

/** Create & upload the mipmapped 5-layer 2D terrain texture array + anisotropic sampler on GPU. */
export function createTerrainTextureArray(device) {
  const mipCount = Math.floor(Math.log2(TEX_SIZE)) + 1;
  const texture = device.createTexture({
    size: [TEX_SIZE, TEX_SIZE, LAYERS],
    mipLevelCount: mipCount,
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  for (let layer = 0; layer < LAYERS; layer++) {
    let pixels = generateLayerPixels(layer);
    let size = TEX_SIZE;
    for (let mip = 0; mip < mipCount; mip++) {
      device.queue.writeTexture(
        { texture, mipLevel: mip, origin: [0, 0, layer] },
        pixels,
        { bytesPerRow: size * 4, rowsPerImage: size },
        [size, size, 1],
      );
      if (size > 1) {
        pixels = downsample2x(pixels, size);
        size >>= 1;
      }
    }
  }

  const sampler = device.createSampler({
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    maxAnisotropy: 8,
  });

  return {
    texture,
    view: texture.createView({ dimension: '2d-array' }),
    sampler,
  };
}
