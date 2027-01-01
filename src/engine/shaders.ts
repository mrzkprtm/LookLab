export const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

export const FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uImage;
uniform sampler3D uLut;
uniform float uLutSize;
uniform float uHasLut;

uniform vec2 uTexel;      // tap spacing in source uv
uniform mat3 uMap;        // output px (y-down) -> source px (y-down): view + stabilization
uniform mat3 uView;       // output px -> frame px (view only, for frame-locked effects)
uniform vec2 uOutSize;
uniform vec2 uSrcSize;
uniform float uBaseLod;   // mip level that matches output size
uniform float uLocalLod;  // mip level used for local tone mapping
uniform int uMode;        // 0 = render, 1 = bake LUT (color ops only)
uniform int uGlobalTone;  // 1 = shadows/highlights use pixel luma (matches video export)
uniform int uFast;        // 1 = cheaper detail kernels (live camera preview/recording)
uniform float uSplit;     // compare split position, < 0 disables
uniform float uSeed;
uniform float uAspect;
uniform vec2 uSrcTexel;  // 1 / source size

uniform float uExposure, uContrast, uHighlights, uShadows, uWhites, uBlacks;
uniform float uTemp, uTint, uSat, uVib, uFade;
uniform float uSharpen, uClarity, uDenoise, uGrain, uVignette, uChromaNR, uDehaze, uDeblock;
uniform float uSplitShadowHue, uSplitHighHue, uSplitAmount, uSplitBalance;
uniform float uLutStrength;

vec3 toLin(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 toSrgb(vec3 c) {
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 hue2rgb(float h) {
  vec3 k = abs(fract(h + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0;
  return clamp(k, 0.0, 1.0);
}
float hash(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}
vec3 tap(vec2 uv, float lod) { return textureLod(uImage, uv, lod).rgb; }

vec2 outPx() { return vec2(vUv.x * uOutSize.x, (1.0 - vUv.y) * uOutSize.y); }
vec2 toTexUv(vec2 px) { return vec2(px.x / uSrcSize.x, 1.0 - px.y / uSrcSize.y); }

// Smooth 8x8 block edges (JPEG / H.264 compression) when viewing near 1:1.
vec3 deblock(vec2 uv, vec3 c) {
  if (uDeblock <= 0.0 || uBaseLod > 0.6) return c;
  vec2 tx = 1.0 / uSrcSize;
  vec2 px = vec2(uv.x * uSrcSize.x, (1.0 - uv.y) * uSrcSize.y);
  int bx = int(floor(px.x)) % 8;
  int by = int(floor(px.y)) % 8;
  float alpha = 0.025 + uDeblock * 0.09;
  vec3 r = c;
  if (bx == 7 || bx == 0) {
    vec2 d = vec2(bx == 7 ? tx.x : -tx.x, 0.0);
    vec3 q0 = tap(uv + d, 0.0), q1 = tap(uv + 2.0 * d, 0.0), p1 = tap(uv - d, 0.0);
    float stp = abs(luma(q0) - luma(c));
    float flat_ = max(abs(luma(p1) - luma(c)), abs(luma(q1) - luma(q0)));
    if (stp < alpha && flat_ < alpha * 0.6) r = mix(r, (p1 + 2.0 * c + 2.0 * q0 + q1) / 6.0, min(1.0, uDeblock * 1.3));
  }
  if (by == 7 || by == 0) {
    vec2 d = vec2(0.0, by == 7 ? -tx.y : tx.y); // texture y is up, image y is down
    vec3 q0 = tap(uv + d, 0.0), q1 = tap(uv + 2.0 * d, 0.0), p1 = tap(uv - d, 0.0);
    float stp = abs(luma(q0) - luma(c));
    float flat_ = max(abs(luma(p1) - luma(c)), abs(luma(q1) - luma(q0)));
    if (stp < alpha && flat_ < alpha * 0.6) r = mix(r, (p1 + 2.0 * r + 2.0 * q0 + q1) / 6.0, min(1.0, uDeblock * 1.3));
  }
  return r;
}

void main() {
  bool bake = uMode == 1;
  vec2 uv = toTexUv((uMap * vec3(outPx(), 1.0)).xy);
  vec2 fuv = (uView * vec3(outPx(), 1.0)).xy / uSrcSize; // frame-relative 0..1 (y-down)
  vec3 src = bake ? texelFetch(uImage, ivec2(gl_FragCoord.xy), 0).rgb : tap(uv, uBaseLod);
  if (!bake) src = deblock(uv, src);

  if (!bake && uSplit >= 0.0 && vUv.x < uSplit) {
    outColor = vec4(src, 1.0);
    return;
  }

  vec3 c = src;
  float localL;

  if (!bake) {
    // --- 5x5 pass: edge-aware (bilateral) denoise + gaussian for sharpening ---
    float sigR = 0.025 + uDenoise * 0.11;
    float inv2r = 1.0 / (2.0 * sigR * sigR);
    vec3 bsum = vec3(0.0);
    float bw = 0.0;
    float gsum = 0.0;
    float gw = 0.0;
    float esum = 0.0;  // edge-preserving, noise-free luma used as the sharpening signal
    float ew = 0.0;
    const float inv2e = 1.0 / (2.0 * 0.09 * 0.09);
    float srcL = luma(src);
    // fast mode (live camera on mobile GPUs): 3x3 taps spread over the same footprint
    int kr = uFast == 1 ? 1 : 2;
    float ksp = uFast == 1 ? 1.6 : 1.0;
    for (int y = -2; y <= 2; y++)
      for (int x = -2; x <= 2; x++) {
        if (abs(x) > kr || abs(y) > kr) continue;
        vec2 o = vec2(float(x), float(y)) * ksp;
        vec3 s = tap(uv + o * uTexel, uBaseLod);
        float ws = exp(-dot(o, o) / 4.5);
        vec3 dc = s - src;
        float wr = exp(-dot(dc, dc) * inv2r);
        bsum += s * ws * wr;
        bw += ws * wr;
        gsum += luma(s) * ws;
        gw += ws;
        float we = ws * exp(-dot(dc, dc) * inv2e);
        esum += luma(s) * we;
        ew += we;
      }
    vec3 nr = bsum / bw;
    float gL = gsum / gw;
    c = mix(src, nr, clamp(uDenoise * 1.6, 0.0, 1.0));

    // --- chroma noise (colored dots): blur color, keep luma, respect edges ---
    if (uChromaNR > 0.0) {
      float L0 = luma(c);
      vec3 csum = vec3(0.0);
      float cw = 0.0;
      float lod = uBaseLod + 1.5;
      for (int i = 0; i < 9; i++) {
        if (uFast == 1 && (i == 0 || i == 2 || i == 6 || i == 8)) continue;
        vec2 o = vec2(float(i % 3 - 1), float(i / 3 - 1)) * 3.0;
        vec3 s = tap(uv + o * uTexel, lod);
        float dl = luma(s) - L0;
        float w = exp(-dl * dl * 200.0);
        csum += (s - luma(s)) * w;
        cw += w;
      }
      c = L0 + mix(c - L0, csum / cw, uChromaNR);
    }

    // --- low-frequency noise: blotches / mottling from phone ISPs (3..40 px) ---
    // luma: pull flat areas toward a ~12 px neighbourhood mean; real edges and
    // texture (large differences) are left alone
    if (uDenoise > 0.0) {
      float L0 = luma(c);
      float lm = uBaseLod + 2.5;
      vec2 d6 = uTexel * 6.0;
      float Lm = 0.25 * (luma(tap(uv + d6, lm)) + luma(tap(uv - d6, lm)) +
                         luma(tap(uv + vec2(d6.x, -d6.y), lm)) + luma(tap(uv + vec2(-d6.x, d6.y), lm)));
      float thr = 0.015 + uDenoise * 0.06;
      float dd = (L0 - Lm) / thr;
      float wl = exp(-dd * dd) * clamp(uDenoise * 1.3, 0.0, 0.85);
      c += (Lm - L0) * wl;
    }
    // chroma: replace colour with a ~40 px neighbourhood's colour where luma is similar
    if (uChromaNR > 0.0) {
      float L0 = luma(c);
      float lc = uBaseLod + 4.0;
      vec2 d16 = uTexel * 16.0;
      vec3 s0 = tap(uv, lc);
      vec3 s1 = tap(uv + d16, lc);
      vec3 s2 = tap(uv - d16, lc);
      vec3 s3 = tap(uv + vec2(d16.x, -d16.y), lc);
      vec3 s4 = tap(uv + vec2(-d16.x, d16.y), lc);
      vec3 cs = vec3(0.0);
      float cwt = 0.0;
      for (int i = 0; i < 5; i++) {
        vec3 s = i == 0 ? s0 : i == 1 ? s1 : i == 2 ? s2 : i == 3 ? s3 : s4;
        float dl = (luma(s) - L0) / 0.12;
        float w = exp(-dl * dl);
        cs += (s - luma(s)) * w;
        cwt += w;
      }
      if (cwt > 0.05) c = L0 + mix(c - L0, cs / cwt, clamp(uChromaNR * 0.85, 0.0, 0.85) * min(1.0, cwt));
    }

    // --- smart sharpen: boosts edges/texture, masks out noise, limits halos ---
    if (uSharpen > 0.0) {
      // edges come from the noise-free bilateral; a little raw texture is kept
      float eL = esum / ew;
      float detail = mix(eL, srcL, 0.15) - gL;
      // gate on the noise-free edge magnitude so flat noisy areas stay untouched
      float mask = smoothstep(0.022, 0.055, abs(eL - gL));
      c += clamp(detail, -0.12, 0.12) * mask * uSharpen * 3.0;
    }

    // --- clarity (mid-frequency local contrast) ---
    if (uClarity != 0.0) {
      float cl = uBaseLod + 3.0;
      vec2 o = uTexel * 6.0;
      float lb = 0.25 * (luma(tap(uv + o, cl)) + luma(tap(uv - o, cl)) +
                         luma(tap(uv + vec2(o.x, -o.y), cl)) + luma(tap(uv + vec2(-o.x, o.y), cl)));
      float ls = luma(c);
      float mid = 1.0 - abs(ls * 2.0 - 1.0);
      c += (ls - lb) * uClarity * 1.4 * mid;
    }

    // --- local luminance for Smart-HDR style tone mapping ---
    if (uGlobalTone == 1) {
      localL = luma(toLin(c));
    } else {
      float s = exp2(uLocalLod) * 0.75;
      vec3 b = tap(uv, uLocalLod)
             + tap(uv + vec2( s,  s) * uSrcTexel, uLocalLod)
             + tap(uv + vec2(-s,  s) * uSrcTexel, uLocalLod)
             + tap(uv + vec2( s, -s) * uSrcTexel, uLocalLod)
             + tap(uv + vec2(-s, -s) * uSrcTexel, uLocalLod);
      // blend local with pixel so tone mapping keeps some edge contrast
      localL = mix(luma(toLin(b / 5.0)), luma(toLin(c)), 0.35);
    }
  } else {
    localL = luma(toLin(c));
  }

  // --- dehaze: remove the low-contrast veil (dark-channel style) ---
  if (uDehaze != 0.0) {
    c = clamp(c, 0.0, 1.0);
    if (uDehaze > 0.0) {
      float t;
      if (bake || uGlobalTone == 1) {
        t = uDehaze * 0.1;
      } else {
        vec3 veil = tap(uv, max(uBaseLod, uLocalLod - 1.0));
        t = clamp(min(veil.r, min(veil.g, veil.b)) * uDehaze * 0.5, 0.0, 0.45);
      }
      c = (c - t) / (1.0 - t);
      c = mix(vec3(luma(c)), c, 1.0 + uDehaze * 0.25);
    } else {
      c = mix(c, vec3(0.78), -uDehaze * 0.35);
    }
    if (bake || uGlobalTone == 1) localL = luma(toLin(c));
  }

  // --- linear light: exposure, white balance, shadows/highlights ---
  vec3 lin = toLin(c);
  float ev = exp2(uExposure);
  lin *= ev;
  lin *= vec3(1.0 + 0.22 * uTemp + 0.04 * uTint, 1.0 - 0.12 * uTint, 1.0 - 0.22 * uTemp + 0.04 * uTint);

  float lp = pow(clamp(localL * ev, 0.0, 1.0), 1.0 / 2.2);
  float wS = 1.0 - smoothstep(0.0, 0.55, lp);
  float wH = smoothstep(0.4, 1.0, lp);
  lin *= exp2(uShadows * 1.25 * wS + uHighlights * 1.1 * wH);

  vec3 g = toSrgb(lin);

  // --- levels: blacks / whites ---
  float bp = -uBlacks * 0.07;
  float wp = 1.0 - uWhites * 0.12;
  g = (g - bp) / (wp - bp);
  g = clamp(g, 0.0, 1.0);

  // --- contrast S-curve ---
  vec3 sc = g * g * (3.0 - 2.0 * g);
  g = uContrast >= 0.0 ? mix(g, sc, uContrast) : mix(g, 0.5 + (g - 0.5) * 0.55, -uContrast);

  // --- saturation / vibrance (skin-aware) ---
  float L = luma(g);
  float mx = max(g.r, max(g.g, g.b));
  float mn = min(g.r, min(g.g, g.b));
  float chroma = mx - mn;
  float skin = (g.r >= g.g && g.g >= g.b) ? smoothstep(0.05, 0.25, chroma) * (1.0 - smoothstep(0.35, 0.6, chroma)) : 0.0;
  float vib = uVib * (1.0 - chroma) * (uVib > 0.0 ? (1.0 - skin * 0.6) : 1.0);
  g = mix(vec3(L), g, max(0.0, 1.0 + uSat + vib));

  // --- split toning ---
  if (uSplitAmount > 0.0) {
    L = luma(g);
    float pivot = 0.5 + uSplitBalance * 0.3;
    float ws = 1.0 - smoothstep(0.0, pivot + 0.15, L);
    float wh = smoothstep(pivot - 0.15, 1.0, L);
    vec3 hs = hue2rgb(uSplitShadowHue / 360.0);
    vec3 hh = hue2rgb(uSplitHighHue / 360.0);
    g += (hs - luma(hs)) * ws * uSplitAmount * 0.3;
    g += (hh - luma(hh)) * wh * uSplitAmount * 0.3;
  }

  // --- fade ---
  g = g * (1.0 - uFade * 0.2) + uFade * 0.1;

  // --- 3D LUT ---
  if (uHasLut > 0.5 && uLutStrength > 0.0) {
    vec3 lc = clamp(g, 0.0, 1.0) * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize;
    g = mix(g, texture(uLut, lc).rgb, uLutStrength);
  }

  if (!bake) {
    // --- vignette ---
    vec2 d = (fuv - 0.5) * vec2(uAspect > 1.0 ? 1.0 : uAspect, uAspect > 1.0 ? 1.0 / uAspect : 1.0);
    float r = length(d) * 1.414;
    float vmask = smoothstep(0.35, 1.05, r);
    g = uVignette >= 0.0 ? g * (1.0 - uVignette * vmask * 0.75) : mix(g, vec3(1.0), -uVignette * vmask * 0.5);

    // --- grain ---
    if (uGrain > 0.0) {
      float n = hash(gl_FragCoord.xy + uSeed * 37.0) + hash(gl_FragCoord.yx * 1.37 + uSeed) - 1.0;
      float lw = 1.0 - abs(luma(g) * 2.0 - 1.0) * 0.6;
      g += n * uGrain * 0.11 * lw;
    }
  }

  outColor = vec4(clamp(g, 0.0, 1.0), 1.0);
}
`

/** Recursive temporal denoiser (video): blends with the previous cleaned frame where they agree. */
export const TEMPORAL_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uCur;
uniform sampler2D uPrev;
uniform float uStrength;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 c = texelFetch(uCur, p, 0).rgb;
  vec3 h = texelFetch(uPrev, p, 0).rgb;
  // per-channel RMS difference: noise-sized differences blend, real motion doesn't
  float sigma = 0.03 + uStrength * 0.09;
  vec3 d = c - h;
  float w = uStrength * 0.9 * exp(-(dot(d, d) / 3.0) / (2.0 * sigma * sigma));
  outColor = vec4(mix(c, h, w), 1.0);
}
`
