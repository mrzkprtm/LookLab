#version 300 es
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
