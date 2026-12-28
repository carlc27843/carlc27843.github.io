// Placement core of the review app: draws bricks the way a LEGO booklet does, scores them against a picture
// of the page, and ranks the places where one brick could go. Port of sprite/tone/perr/batch/poses/_rank from
// the Python solver, for one brick at a time and pictures without arrows.
// Plain C++ with no libraries. See build.sh. Units are LDraw units, -Y up; a view is a 3x3 matrix (rows right, down, forward).
#include <stdint.h>
#define API extern "C" __attribute__((visibility("default")))
typedef uint8_t u8;
static inline float fabs_(float x) { return __builtin_fabsf(x); }
static inline float sqrt_(float x) { return __builtin_sqrtf(x); }
static inline float floor_(float x) { return __builtin_floorf(x); }
static inline float ceil_(float x) { return __builtin_ceilf(x); }
static inline int rnd(float x) { return (int)__builtin_rintf(x); }
template <class T> static T mn(T a, T b) { return a < b ? a : b; }
template <class T> static T mx(T a, T b) { return a > b ? a : b; }
extern "C" void* memset(void* p, int v, unsigned long n) { u8* q = (u8*)p; while (n--) *q++ = (u8)v; return p; }
extern "C" void* memcpy(void* p, const void* s, unsigned long n) { u8* q = (u8*)p; const u8* r = (const u8*)s; while (n--) *q++ = *r++; return p; }

// Memory: a stack. Parts stay for good; everything else is released after each call.
extern u8 __heap_base;
static uintptr_t top;
static void need(uintptr_t end) {
  uintptr_t have = __builtin_wasm_memory_size(0) << 16;
  if (end > have && __builtin_wasm_memory_grow(0, ((end - have) >> 16) + 16) == (unsigned long)-1) __builtin_trap();
}
API void* alloc(int n) { if (!top) top = (uintptr_t)&__heap_base; top = (top + 15) & ~(uintptr_t)15; void* p = (void*)top; top += n; need(top); return p; }
API uintptr_t mark() { alloc(0); return top; }
API void release(uintptr_t m) { top = m; }
template <class T> static T* make(int n) { return (T*)alloc(n * (int)sizeof(T)); }

struct Con { float kind, sub, pol, half, p[3], a[3]; };
struct Part { const int16_t* tri; int nv; const Con* con; int nc; const float* sym; int ns; const u8* grid; int dim[3]; float lo[3]; const int16_t* pts; int np; float r; };
struct Sprite { float *z, *rgb; u8* m; int W, H, ox, oy, area; };
struct Brick { int part, color; float M[12]; Sprite sp; };     // M is a 3x4 matrix, row by row
static Part parts[600]; static int nparts;
static float pal[1200][3]; static u8 lite[1200];
static Brick model[1200]; static int nmodel;
static float R[9], S, OX, OY, Z0, LENS;                                // LENS: distance of the camera, 0 for none (seen from infinitely far)
static int W, H; static float *T, *LO, *HI, *E0; static u8* BACK;    // the picture
static float *Z, *E; static int* ID;                                   // the drawing on top of it
static float bg[3];

enum { STUD, HOLE, AXLE, HINGE, BALL, FIXED };            // con.kind
enum { S_STUD, S_OPEN, S_HOLE, S_TUBE, S_POST, S_PIN, S_AXLE, S_BAR, S_SOCKET, S_CROSS, S_CLIP };   // con.sub, others from 20 up
API int add_part(const int16_t* tri, int nv, const Con* con, int nc, const float* sym, int ns, const u8* grid, int dx, int dy, int dz, float lx, float ly, float lz, const int16_t* pts, int np, float r) {
  if (nparts >= 600) return -1;
  Part& p = parts[nparts]; p = {tri, nv, con, nc, sym, ns, grid, {dx, dy, dz}, {lx, ly, lz}, pts, np, r}; return nparts++;
}
API void set_color(int c, float r, float g, float b, int l) { if (c >= 0 && c < 1200) { pal[c][0] = r; pal[c][1] = g; pal[c][2] = b; lite[c] = l; } }
API void set_view(const float* r, float s, float ox, float oy, float z0, float lens) { for (int i = 0; i < 9; i++) R[i] = r[i]; S = s; OX = ox; OY = oy; Z0 = z0; LENS = lens; }
// Nearer things are drawn larger; z is the depth from the middle of the build.
static inline float size_at(float z) { return LENS > 0 ? LENS / (LENS + z) : 1.f; }
API void clear_model() { nmodel = 0; }
API int add_brick(int part, int color, const float* m) { if (nmodel >= 1200) return -1; Brick& b = model[nmodel]; b.part = part; b.color = color; for (int i = 0; i < 12; i++) b.M[i] = m[i]; b.sp.z = 0; return nmodel++; }

static void sort(float* a, int n) { for (int g = n / 2; g; g /= 2) for (int i = g; i < n; i++) { float x = a[i]; int j = i; for (; j >= g && a[j - g] > x; j -= g) a[j] = a[j - g]; a[j] = x; } }
static inline float soft(float d) { return d / (d + 70.f); }
// The picture, RGBA bytes. Its memory must stay in place until the next picture.
API void set_picture(const u8* px, int w, int h, float* store) {
  W = w; H = h; int n = w * h; T = store; LO = T + 3 * n; HI = LO + 3 * n; E0 = HI + 3 * n; Z = E0 + n; E = Z + n; ID = (int*)(E + n); BACK = (u8*)(ID + n);
  for (int i = 0; i < n; i++) for (int j = 0; j < 3; j++) T[3 * i + j] = px[4 * i + j];
  uintptr_t m = mark(); float* a = make<float>(2 * (w + h));
  for (int j = 0; j < 3; j++) {
    int k = 0; for (int x = 0; x < w; x++) { a[k++] = T[3 * x + j]; a[k++] = T[3 * ((h - 1) * w + x) + j]; }
    for (int y = 0; y < h; y++) { a[k++] = T[3 * y * w + j]; a[k++] = T[3 * (y * w + w - 1) + j]; }
    sort(a, k); bg[j] = (a[k / 2] + a[(k - 1) / 2]) / 2;
  }
  release(m);
  for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
    int i = y * w + x; float far = 0, sum = 0, out = 0;
    for (int j = 0; j < 3; j++) {
      float l = 1e9, g = -1e9;
      for (int yy = mx(y - 1, 0); yy <= mn(y + 1, h - 1); yy++) for (int xx = mx(x - 1, 0); xx <= mn(x + 1, w - 1); xx++) { float v = T[3 * (yy * w + xx) + j]; l = mn(l, v); g = mx(g, v); }
      LO[3 * i + j] = l; HI[3 * i + j] = g; far = mx(far, mx(fabs_(l - bg[j]), fabs_(g - bg[j]))); sum += fabs_(T[3 * i + j] - bg[j]); out += mx(0.f, mx(l - bg[j], bg[j] - g));
    }
    BACK[i] = far < 14; E0[i] = soft(.2f * sum + .8f * out);
  }
}
static inline float err(const float* c, int i) {
  const float *t = T + 3 * i, *l = LO + 3 * i, *h = HI + 3 * i; float a = 0, q = 0;
  for (int j = 0; j < 3; j++) { a += fabs_(c[j] - t[j]); q += mx(0.f, l[j] - c[j]) + mx(0.f, c[j] - h[j]); }
  float d = .2f * a + .8f * q; return BACK[i] ? mn(1.6f, soft(d) + .15f + mx(0.f, d - 12) * .08f) : soft(d);      // empty paper: nothing much may be drawn here
}
// One part, turned by 3x3 A (view times pose), drawn with outlines on its own.
// e: where its origin is, seen from the middle of the picture (right, down, depth).
static Sprite sprite(const Part& p, int own, const float* A, const float* e = 0) {
  static const float O[3] = {0, 0, 0}; if (!e) e = O; const float g0 = size_at(e[2]);
  uintptr_t scratch;
  float x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (int i = 0; i < p.nv; i++) { const int16_t* v = p.tri + 6 * i; float a = v[0] * .05f, b = v[1] * .05f, c = v[2] * .05f, g = size_at(A[6] * a + A[7] * b + A[8] * c + e[2]), x = ((A[0] * a + A[1] * b + A[2] * c + e[0]) * g - e[0] * g0) * S, y = ((A[3] * a + A[4] * b + A[5] * c + e[1]) * g - e[1] * g0) * S; x0 = mn(x0, x); x1 = mx(x1, x); y0 = mn(y0, y); y1 = mx(y1, y); }
  Sprite s; s.ox = (int)floor_(x0) - 1; s.oy = (int)floor_(y0) - 1; s.W = (int)ceil_(x1) + 2 - s.ox; s.H = (int)ceil_(y1) + 2 - s.oy; int n = s.W * s.H, w = s.W;
  s.z = make<float>(n); s.rgb = make<float>(3 * n); s.m = make<u8>(n); s.area = 0;
  scratch = mark(); float* nn = make<float>(3 * n); int16_t* cc = make<int16_t>(n); u8* sd = make<u8>(n);
  for (int i = 0; i < n; i++) { s.z[i] = 1e9f; cc[i] = -1; sd[i] = 0; s.m[i] = 0; }
  for (int t = 0; t + 2 < p.nv; t += 3) {
    float q[3][3]; const int16_t* v = p.tri + 6 * t;
    for (int k = 0; k < 3; k++) { float a = v[6 * k] * .05f, b = v[6 * k + 1] * .05f, c = v[6 * k + 2] * .05f; for (int r = 0; r < 3; r++) q[k][r] = A[3 * r] * a + A[3 * r + 1] * b + A[3 * r + 2] * c; }
    float e1[3], e2[3], N[3]; for (int r = 0; r < 3; r++) { e1[r] = q[1][r] - q[0][r]; e2[r] = q[2][r] - q[0][r]; }
    N[0] = e1[1] * e2[2] - e1[2] * e2[1]; N[1] = e1[2] * e2[0] - e1[0] * e2[2]; N[2] = e1[0] * e2[1] - e1[1] * e2[0];
    float L = sqrt_(N[0] * N[0] + N[1] * N[1] + N[2] * N[2]); if (L < 1e-6f) continue; for (int r = 0; r < 3; r++) N[r] /= L;
    for (int k = 0; k < 3; k++) { float g = size_at(q[k][2] + e[2]); q[k][0] = (q[k][0] + e[0]) * g - e[0] * g0; q[k][1] = (q[k][1] + e[1]) * g - e[1] * g0; }
    float X0 = q[0][0] * S - s.ox, Y0 = q[0][1] * S - s.oy, X1 = q[1][0] * S - s.ox, Y1 = q[1][1] * S - s.oy, X2 = q[2][0] * S - s.ox, Y2 = q[2][1] * S - s.oy, D = (X1 - X0) * (Y2 - Y0) - (X2 - X0) * (Y1 - Y0);
    if (fabs_(D) < 1e-6f) continue;
    int xa = mx(0, (int)ceil_(mn(X0, mn(X1, X2)) - .5f)), xb = mn(s.W - 1, (int)floor_(mx(X0, mx(X1, X2)) - .5f)), ya = mx(0, (int)ceil_(mn(Y0, mn(Y1, Y2)) - .5f)), yb = mn(s.H - 1, (int)floor_(mx(Y0, mx(Y1, Y2)) - .5f));
    int col = v[3] < 0 ? own : v[3], side = ((const int8_t*)(v + 4))[3] != 0;
    for (int y = ya; y <= yb; y++) for (int x = xa; x <= xb; x++) {
      float px = x + .5f - X0, py = y + .5f - Y0, w1 = (px * (Y2 - Y0) - (X2 - X0) * py) / D, w2 = ((X1 - X0) * py - px * (Y1 - Y0)) / D;
      if (w1 < -1e-5f || w2 < -1e-5f || w1 + w2 > 1 + 1e-5f) continue;
      float z = q[0][2] + w1 * (q[1][2] - q[0][2]) + w2 * (q[2][2] - q[0][2]); int i = y * w + x;
      if (z < s.z[i] - .02f) { s.z[i] = z; nn[3 * i] = N[0]; nn[3 * i + 1] = N[1]; nn[3 * i + 2] = N[2]; cc[i] = (int16_t)col; sd[i] = side; }
    }
  }
  static const int DY[4] = {0, 1, 0, -1}, DX[4] = {1, 0, -1, 0};
  for (int y = 0; y < s.H; y++) for (int x = 0; x < s.W; x++) {
    int i = y * w + x; if (cc[i] < 0) continue;
    s.m[i] = 1; s.area++; int edge = 0;          // how many neighbours lie across a line; 9 for the rim of a stud, whose lines are solid
    const float* a = nn + 3 * i;
    for (int k = 0; k < 4; k++) {
      int yy = y + DY[k], xx = x + DX[k]; if (yy < 0 || xx < 0 || yy >= s.H || xx >= s.W) continue;
      int j = yy * w + xx; if (cc[j] < 0) { edge++; continue; }
      const float* b = nn + 3 * j; float d = fabs_(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
      if (cc[j] != cc[i] && sd[j] == sd[i] && d > .98f && fabs_(s.z[i] - s.z[j]) < 3) continue;      // the border of a print is not a line
      if (cc[j] != cc[i] || sd[j] != sd[i]) edge += 9; else if (d < .75f || fabs_(s.z[i] - s.z[j]) > 6) edge++;
    }
    int c = cc[i] < 1200 ? cc[i] : 0; float* o = s.rgb + 3 * i; bool L = lite[c];
    if (edge && (L || edge > 8)) o[0] = o[1] = o[2] = L ? 170.f : 35.f;
    else if (sd[i] && !L) o[0] = o[1] = o[2] = 25.f;
    else {
      float up = fabs_(a[1] * .819152f + a[2] * .573576f); up *= up;
      float nx = a[0] * (a[2] > 0 ? -1.f : 1.f) / mx(sqrt_(mx(1 - up, 0.f)), 1e-3f), q = up * .965f + (1 - up) * mn(mx(.96087f + .068208f * nx, .9f), 1.f);
      for (int j = 0; j < 3; j++) o[j] = mn(255.f, pal[c][j] * q);
      if (edge) { float t = edge < 2 ? .45f : edge < 3 ? .6f : .82f; for (int j = 0; j < 3; j++) o[j] += t * (35 - o[j]); }      // a thin line is not solid black at this size
    }
  }
  release(scratch); return s;
}
static void mul(const float* A, const float* M, float* o) { for (int r = 0; r < 3; r++) for (int c = 0; c < 3; c++) o[3 * r + c] = A[3 * r] * M[c] + A[3 * r + 1] * M[4 + c] + A[3 * r + 2] * M[8 + c]; }
static void seen(const float* t, float* e) { e[0] = R[0] * t[0] + R[1] * t[1] + R[2] * t[2] + (OX - .5f * W) / S; e[1] = R[3] * t[0] + R[4] * t[1] + R[5] * t[2] + (OY - .5f * H) / S; e[2] = R[6] * t[0] + R[7] * t[1] + R[8] * t[2] - Z0; }
static void where(const float* t, int& x, int& y, float& z) { float e[3]; seen(t, e); float g = size_at(e[2]) * S; x = rnd(.5f * W + e[0] * g); y = rnd(.5f * H + e[1] * g); z = e[2]; }
static void paste(const Sprite& s, int x0, int y0, float dz, int id) {
  for (int y = mx(0, -y0); y < s.H && y + y0 < H; y++) for (int x = mx(0, -x0); x < s.W && x + x0 < W; x++) {
    int k = y * s.W + x, i = (y + y0) * W + x + x0; if (!s.m[k] || s.z[k] + dz >= Z[i] - .05f) continue;
    Z[i] = s.z[k] + dz; ID[i] = id; E[i] = err(s.rgb + 3 * k, i);
  }
}
// Draw the model over the picture, leaving out brick `skip`. Returns the share of the picture left unexplained.
API float draw(int skip) {
  int n = W * H; float a = 0, b = 0; for (int i = 0; i < n; i++) { Z[i] = 1e9f; E[i] = E0[i]; ID[i] = -1; a += E0[i]; }
  for (int k = 0; k < nmodel; k++) if (k != skip) {
    Brick& m = model[k]; uintptr_t t = mark(); float A[9], t3[3] = {m.M[3], m.M[7], m.M[11]}; mul(R, m.M, A); float e[3]; seen(t3, e); Sprite s = sprite(parts[m.part], m.color, A, e); int x, y; float z; where(t3, x, y, z); paste(s, x + s.ox, y + s.oy, z, k); release(t);
  }
  for (int i = 0; i < n; i++) b += E[i];
  return a > 0 ? b / a : 0;
}
// After draw: visible pixels and summed error of one brick.
API void brick_error(int k, float* out) { out[0] = out[1] = 0; for (int i = 0; i < W * H; i++) if (ID[i] == k) { out[0]++; out[1] += E[i]; } }
struct Fit { float gain, vis; };
static Fit fit(const Sprite& s, int x0, int y0, float dz, int st) {
  float d = 0; int v = 0;
  for (int y = 0; y < s.H; y += st) for (int x = st > 1 ? (y / st) % 2 : 0; x < s.W; x += st) {
    int k = y * s.W + x; if (!s.m[k]) continue;
    int X = x + x0, Y = y + y0; if (X < 0 || Y < 0 || X >= W || Y >= H) { d += 1.6f; v++; continue; }
    int i = Y * W + X; if (s.z[k] + dz >= Z[i] - .05f) continue;
    v++; d += err(s.rgb + 3 * k, i) - E[i];
  }
  return {d * st * st, (float)v * st * st};
}
static bool mates(const Con& p, const Con& q) {            // p goes into q
  int k = (int)p.kind, a = (int)p.sub, b = (int)q.sub;
  if (k == STUD && (int)q.kind == HOLE) return (a == S_STUD && (b == S_HOLE || b == S_TUBE)) || (a == S_OPEN && (b == S_HOLE || b == S_TUBE || b == S_POST));
  if (k != (int)q.kind) return false;
  if (k == AXLE) return (a == S_PIN && b == S_SOCKET) || (a == S_AXLE && (b == S_SOCKET || b == S_CROSS)) || (a == S_BAR && (b == S_CLIP || b == S_CROSS));
  return k >= HINGE && p.sub == q.sub && p.pol == 1 && q.pol == 2;
}
static void apply(const float* M, const float* p, float* o) { for (int r = 0; r < 3; r++) o[r] = M[4 * r] * p[0] + M[4 * r + 1] * p[1] + M[4 * r + 2] * p[2] + M[4 * r + 3]; }
static void turn(const float* M, const float* p, float* o) { for (int r = 0; r < 3; r++) o[r] = M[4 * r] * p[0] + M[4 * r + 1] * p[1] + M[4 * r + 2] * p[2]; }
static float hits(const Part& a, const float* A, const Part& b, const float* B) {     // share of a's inside that lies inside b
  if (!a.np) return 0; int n = 0;
  for (int i = 0; i < a.np; i++) {
    float p[3] = {a.pts[3 * i] * .05f, a.pts[3 * i + 1] * .05f, a.pts[3 * i + 2] * .05f}, w[3]; apply(A, p, w); for (int j = 0; j < 3; j++) w[j] -= B[4 * j + 3];
    int c[3]; bool in = true;
    for (int j = 0; j < 3; j++) { float v = (B[j] * w[0] + B[4 + j] * w[1] + B[8 + j] * w[2] - b.lo[j]) / 2.f; if (v < 0 || v >= b.dim[j]) { in = false; break; } c[j] = (int)v; }
    if (in && b.grid[(c[0] * b.dim[1] + c[1]) * b.dim[2] + c[2]]) n++;
  }
  return (float)n / a.np;
}
// Does a brick in pose M run into the model (without brick `skip`)?
API int clashes(int part, const float* M, int skip) {
  const Part& p = parts[part];
  for (int k = 0; k < nmodel; k++) if (k != skip) {
    const Brick& b = model[k]; const Part& q = parts[b.part]; float d = 0; for (int j = 3; j < 12; j += 4) d += (M[j] - b.M[j]) * (M[j] - b.M[j]);
    if (d > (p.r + q.r) * (p.r + q.r)) continue;
    if (hits(p, M, q, b.M) > .05f || hits(q, b.M, p, M) > .05f) return 1;
  }
  return 0;
}
struct Free { const Con* c; float p[3], a[3]; bool used; };
struct Cand { int r; float t[3], n, e; };
static void rot_between(const float* a, const float* b, float* o) {
  float v[3] = {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}, c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (c < -.9999f) {
    int k = fabs_(a[0]) <= fabs_(a[1]) && fabs_(a[0]) <= fabs_(a[2]) ? 0 : fabs_(a[1]) <= fabs_(a[2]) ? 1 : 2; float e[3] = {0, 0, 0}; e[k] = 1;
    float p[3] = {a[1] * e[2] - a[2] * e[1], a[2] * e[0] - a[0] * e[2], a[0] * e[1] - a[1] * e[0]}, L = sqrt_(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]); for (int i = 0; i < 3; i++) p[i] /= L;
    for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) o[3 * i + j] = 2 * p[i] * p[j] - (i == j); return;
  }
  float K[9] = {0, -v[2], v[1], v[2], 0, -v[0], -v[1], v[0], 0};
  for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) o[3 * i + j] = (i == j) + K[3 * i + j] + (K[3 * i] * K[j] + K[3 * i + 1] * K[3 + j] + K[3 * i + 2] * K[6 + j]) / (1 + c);
}
static void m3(const float* a, const float* b, float* o) { for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) o[3 * i + j] = a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j]; }
static bool near9(const float* a, const float* b) { for (int i = 0; i < 9; i++) if (fabs_(a[i] - b[i]) > .02f) return false; return true; }
// Every pose where a connection point of the part meets a free one of the model (without `skip`).
struct Cands { float (*RS)[9]; int nr; Cand* C; int nc; };
static Cands candidates(int part, int skip) {
  const Part& P = parts[part];
  int nf = 0; for (int k = 0; k < nmodel; k++) if (k != skip) nf += parts[model[k].part].nc;
  Free* F = make<Free>(nf); nf = 0;
  for (int k = 0; k < nmodel; k++) if (k != skip) for (int i = 0; i < parts[model[k].part].nc; i++) { Free& f = F[nf++]; f.c = parts[model[k].part].con + i; apply(model[k].M, f.c->p, f.p); turn(model[k].M, f.c->a, f.a); f.used = false; }
  for (int i = 0; i < nf; i++) if ((int)F[i].c->kind == STUD) for (int j = 0; j < nf; j++) if ((int)F[j].c->kind == HOLE && mates(*F[i].c, *F[j].c)) {       // covered studs are taken
    float d = 0, a = 0; for (int r = 0; r < 3; r++) { d += (F[i].p[r] - F[j].p[r]) * (F[i].p[r] - F[j].p[r]); a += F[i].a[r] * F[j].a[r]; }
    if (d < 9 && a > .95f) { F[i].used = true; break; }
  }
  // Group the free points by axis so that each turn of the part is worked out once.
  const int MA = 64, MR = 400, HS = 1 << 17; float (*AX)[3] = (float(*)[3])make<float>(3 * MA); int na = 0; int* ag = make<int>(nf);
  for (int i = 0; i < nf; i++) { ag[i] = -1; if (F[i].used) continue; int k = 0; for (; k < na; k++) if (fabs_(AX[k][0] - F[i].a[0]) + fabs_(AX[k][1] - F[i].a[1]) + fabs_(AX[k][2] - F[i].a[2]) < .02f) break; if (k == MA) continue; if (k == na) { for (int r = 0; r < 3; r++) AX[k][r] = F[i].a[r]; na++; } ag[i] = k; }
  float (*RS)[9] = (float(*)[9])make<float>(9 * MR); int nr = 0, nc = 0; const int MC = HS / 2; Cand* C = make<Cand>(MC); int* hash = make<int>(HS); for (int i = 0; i < HS; i++) hash[i] = -1;
  for (int c = 0; c < P.nc; c++) for (int g = 0; g < na; g++) for (int sg = 1; sg >= ((int)P.con[c].kind == AXLE || (int)P.con[c].kind == HINGE ? -1 : 1); sg -= 2) {
    const Con& me = P.con[c]; bool any = false; for (int i = 0; i < nf && !any; i++) any = ag[i] == g && (mates(me, *F[i].c) || mates(*F[i].c, me)); if (!any) continue;
    float ax[3] = {AX[g][0] * sg, AX[g][1] * sg, AX[g][2] * sg}, B[9]; rot_between(me.a, ax, B);
    for (int k = 0; k < 4; k++) {
      static const float CS[4] = {1, 0, -1, 0}, SN[4] = {0, 1, 0, -1}; float q[9], Q[9], X[9] = {0, -ax[2], ax[1], ax[2], 0, -ax[0], -ax[1], ax[0], 0};
      for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) q[3 * i + j] = (i == j) + SN[k] * X[3 * i + j] + (1 - CS[k]) * (X[3 * i] * X[j] + X[3 * i + 1] * X[3 + j] + X[3 * i + 2] * X[6 + j]);
      m3(q, B, Q);
      // Turning a symmetric part into itself gives nothing new: use a turn that is already in the list if there is one.
      int ri = -1; float off[3] = {0, 0, 0};
      for (int y = 0; y < mx(P.ns, 1) && ri < 0; y++) { float U[9] = {1, 0, 0, 0, 1, 0, 0, 0, 1}, V[9]; const float* Y = P.sym + 12 * y; if (P.ns) for (int r = 0; r < 3; r++) for (int j = 0; j < 3; j++) U[3 * r + j] = Y[4 * r + j]; m3(Q, U, V);
        for (int i = 0; i < nr; i++) if (near9(RS[i], V)) { ri = i; if (P.ns) for (int r = 0; r < 3; r++) off[r] = Q[3 * r] * Y[3] + Q[3 * r + 1] * Y[7] + Q[3 * r + 2] * Y[11]; break; } }
      if (ri < 0) { if (nr == MR) continue; ri = nr++; for (int i = 0; i < 9; i++) RS[ri][i] = Q[i]; }
      float mp[3]; for (int r = 0; r < 3; r++) mp[r] = Q[3 * r] * me.p[0] + Q[3 * r + 1] * me.p[1] + Q[3 * r + 2] * me.p[2] - off[r];
      for (int i = 0; i < nf; i++) if (ag[i] == g && (mates(me, *F[i].c) || mates(*F[i].c, me))) {
        float slide[48]; int ns = 0; slide[ns++] = 0;
        if ((int)me.kind == AXLE) { float h1 = mx(me.half, 4.f), h2 = mx(F[i].c->half, 4.f); int r = (int)((h1 + h2 - 4) / 10); if (fabs_(h1 - h2) > .01f) { slide[ns++] = h1 - h2; slide[ns++] = h2 - h1; } for (int o = -mn(r, 20); o <= mn(r, 20); o++) if (o) slide[ns++] = 10.f * o; }
        for (int o = 0; o < ns; o++) {
          float t[3]; int key[3]; for (int r = 0; r < 3; r++) { t[r] = F[i].p[r] + AX[g][r] * slide[o] - mp[r]; key[r] = rnd(t[r] / 1.5f); }
          uint32_t h = (uint32_t)(ri * 73856093) ^ (uint32_t)(key[0] * 19349663) ^ (uint32_t)(key[1] * 83492791) ^ (uint32_t)(key[2] * 50331653); h ^= h >> 15; h &= HS - 1;
          for (;; h = (h + 1) & (HS - 1)) { int j = hash[h]; if (j < 0) { if (nc < MC) { hash[h] = nc; C[nc++] = {ri, {t[0], t[1], t[2]}, 1, 0}; } break; } if (C[j].r == ri && rnd(C[j].t[0] / 1.5f) == key[0] && rnd(C[j].t[1] / 1.5f) == key[1] && rnd(C[j].t[2] / 1.5f) == key[2]) { C[j].n++; break; } }
        }
      }
    }
  }
  return {RS, nr, C, nc};
}
static void matrix(const Cands& c, const Cand& k, float* M) { for (int r = 0; r < 3; r++) { for (int j = 0; j < 3; j++) M[4 * r + j] = c.RS[k.r][3 * r + j]; M[4 * r + 3] = k.t[r]; } }
// All of those poses, unscored: rows of 3x4 matrix and number of connections. Returns how many; `where` gets the address of the rows,
// which stay valid until the next release.
API int places(int part, int skip, float** where) {
  Cands c = candidates(part, skip); float* o = make<float>(13 * mx(c.nc, 1)); *where = o;
  for (int i = 0; i < c.nc; i++) { matrix(c, c.C[i], o + 13 * i); o[13 * i + 12] = c.C[i].n; } return c.nc;
}
// How much one more brick would change the summed error of the last draw (negative is better).
API float gain(int part, int color, const float* M) {
  uintptr_t m = mark(); float A[9], t[3] = {M[3], M[7], M[11]}, z; int x, y; mul(R, M, A); float e[3]; seen(t, e); Sprite s = sprite(parts[part], color, A, e); ::where(t, x, y, z); float g = fit(s, x + s.ox, y + s.oy, z, 1).gain; release(m); return g;
}
API float picture_error() { float a = 0; for (int i = 0; i < W * H; i++) a += E0[i]; return a; }
// The best places for one brick, given the rest of the model (without `skip`). Writes up to K rows of 3x4 matrix, score (lower is better)
// and visible pixels to `out`, and returns how many. Call after set_picture, set_view and the model are set.
API int rank(int part, int color, int skip, int K, float* out) {
  uintptr_t m0 = mark(); draw(skip); const Part& P = parts[part]; Cands all = candidates(part, skip); float (*RS)[9] = all.RS; Cand* C = all.C; int nr = all.nr, nc = all.nc;
  // A quick look at part of the pixels for all of them, then a full look at the best.
  int st = nc > 400 ? 3 : 2; Sprite* sp = make<Sprite>(nr); for (int i = 0; i < nr; i++) { float A[9]; m3(R, RS[i], A); sp[i] = sprite(P, color, A); }
  auto look = [&](Cand& c, int step) { int x, y; float z; where(c.t, x, y, z); const Sprite& s = sp[c.r]; Fit f = fit(s, x + s.ox, y + s.oy, z, step); c.e = f.gain - 6.f * mn(c.n, 6.f) + (f.vis < .04f * s.area ? 45.f : 0.f); return f.vis; };
  for (int i = 0; i < nc; i++) look(C[i], st);
  float* q = make<float>(nc); for (int i = 0; i < nc; i++) q[i] = C[i].e; sort(q, nc); float cut = nc ? q[mn(nc, 160) - 1] : 0; int n = 0; for (int i = 0; i < nc; i++) if (C[i].e <= cut) C[n++] = C[i];
  for (int i = 0; i < n; i++) if (look(C[i], 1) < 6) C[i].e += 3;
  int got = 0;
  for (int i = 0; i < n && got < K; i++) {
    int b = i; for (int j = i + 1; j < n; j++) if (C[j].e < C[b].e) b = j; Cand c = C[b]; C[b] = C[i]; C[i] = c;
    float M[12]; matrix(all, c, M);
    if (clashes(part, M, skip)) continue;
    float* o = out + 14 * got++; for (int j = 0; j < 12; j++) o[j] = M[j]; o[12] = c.e; o[13] = look(c, 1);
  }
  release(m0); return got;
}
