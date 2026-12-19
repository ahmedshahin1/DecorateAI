/**
 * Server-side 3-D renderer: runs `browser/renderer.js` (Three.js, WebGL) in a headless Chromium page.
 *
 * Chromium: the one Playwright uses on this machine (or RENDER3D_CHROMIUM_PATH). Without a GPU, Chromium renders WebGL
 * with its software rasteriser (SwiftShader) — slower, same image. Files (three.js, the renderer, meshes, the room
 * photo) are served to the page from memory through request interception; nothing is fetched from the network.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { Browser, Page } from "playwright-core";

export type Vec3 = [number, number, number];
export type RenderInstance = {
  id: string;
  /** Mesh key registered with the request (see `meshes`). */
  mesh: string;
  position: Vec3; // metres
  rotationY?: number; // degrees, 0 = front faces the camera
  rotationX?: number;
  rotationZ?: number;
  roughness?: number;
  metalness?: number;
};
export type RoomCameraSpec = { kind: "room"; focalPx: number; horizonY: number; heightCm: number };
export type OrbitCameraSpec = { kind: "orbit"; azimuthDeg: number; elevationDeg: number; fovDeg?: number };
export type LightSpec = {
  keyDir?: Vec3;
  keyIntensity?: number;
  keyColor?: string;
  sky?: string;
  ground?: string;
  hemiIntensity?: number;
  topIntensity?: number;
  fillIntensity?: number;
  envIntensity?: number;
  studioEnv?: boolean;
};
export type Receiver = { kind: "floor"; y?: number; opacity?: number; color?: string } | { kind: "wall"; z: number; opacity?: number; color?: string };
export type RenderRequest = {
  width: number;
  height: number;
  background?: Buffer; // room photo (JPEG/PNG); absent = transparent
  camera: RoomCameraSpec | OrbitCameraSpec;
  lights?: LightSpec;
  receivers?: Receiver[];
  instances: RenderInstance[];
  meshes: Record<string, Buffer>; // key → GLB bytes
  idPass?: boolean;
  /** Shadow map resolution of the key light (render-quality preset): 1024 fast, 2048 balanced, 4096 high. */
  shadowMap?: number;
};
export type RenderResult = { image: Buffer; ids: Record<string, number> | null; idImage: Buffer | null; screen: Record<string, { x: number; y: number; w: number; h: number }>; ms: number };

// Packaged app: RENDER3D_DIR holds renderer.js + three/ (copied by scripts/stage-app.mjs). Development: the sources.
// Development only: resolved through a function so Next's file tracing does not treat the whole project folder as a
// server dependency (a plain process.cwd() path here copied the project, earlier builds included, into the server).
const devPath = (...p: string[]) => resolve(String(Reflect.apply(process.cwd, process, [])), ...p);
const THREE_DIR = process.env.RENDER3D_DIR ? join(process.env.RENDER3D_DIR, "three") : devPath("node_modules", "three");
const RENDERER_JS = process.env.RENDER3D_DIR ? join(process.env.RENDER3D_DIR, "renderer.js") : devPath("src", "server", "render3d", "browser", "renderer.js");

/**
 * The desktop app renders in its own Chromium (Electron): main.cjs installs this backend, which loads the same page in a
 * hidden window and serves `files` from memory. Without it (development, CI, the website) Playwright's Chromium is used.
 */
export type Render3dBackend = {
  render: (spec: unknown, files: Map<string, { body: Buffer; type: string }>, assets: { threeDir: string; rendererJs: string; page: string; origin: string }) => Promise<unknown>;
};
const backend = () => (globalThis as { __decorate3dBackend?: Render3dBackend }).__decorate3dBackend;
export const renderBackendName = () => (backend() ? "electron" : "chromium");
const ORIGIN = "http://render3d.local";

let browserP: Promise<Browser> | null = null;
let launchedWith: string | null = null;
let idle: NodeJS.Timeout | null = null;

async function browser(): Promise<Browser> {
  if (!browserP) {
    browserP = (async () => {
      const { chromium } = await import("playwright-core");
      // Candidates: explicit path, Playwright's own browser, then common system installs.
      const candidates = [process.env.RENDER3D_CHROMIUM_PATH, process.env.PW_CHROMIUM_PATH, undefined, "/opt/pw-browsers/chromium_headless_shell", "/opt/pw-browsers/chromium", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"];
      let last: Error | null = null;
      const args = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
      for (const exe of [...new Set(candidates)]) {
        if (exe !== undefined && !exe) continue;
        if (exe && !existsSync(exe)) continue;
        try {
          const b = await chromium.launch({ executablePath: exe, headless: true, args });
          launchedWith = exe ? basename(exe) : "Playwright Chromium";
          return b;
        } catch (e) {
          last = e as Error;
        }
      }
      // A source checkout (pnpm dev) has no Playwright browser download: use the Chromium-based browser the PC already
      // has — Microsoft Edge ships with every Windows 10/11, Chrome is common on macOS/Linux. Nothing is installed.
      for (const channel of ["msedge", "chrome", "chromium"]) {
        try {
          const b = await chromium.launch({ channel, headless: true, args });
          launchedWith = `system ${channel === "msedge" ? "Microsoft Edge" : channel === "chrome" ? "Google Chrome" : "Chromium"}`;
          return b;
        } catch (e) {
          last ??= e as Error;
        }
      }
      browserP = null;
      throw new Error(`Chromium renderer could not start: no Chromium, Microsoft Edge or Google Chrome was found or it failed to launch (${last?.message.split("\n")[0] ?? "not found"}). Install Microsoft Edge or Google Chrome, or set RENDER3D_CHROMIUM_PATH.`);
    })();
  }
  return browserP;
}

/** Closes the shared browser (tests / scripts). */
export async function closeRenderer() {
  const b = browserP;
  browserP = null;
  if (b) await (await b).close().catch(() => {});
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">{"imports":{"three":"${ORIGIN}/three/build/three.module.js","three/addons/":"${ORIGIN}/three/examples/jsm/"}}</script></head><body><script type="module" src="${ORIGIN}/renderer.js"></script></body></html>`;

async function openPage(files: Map<string, { body: Buffer; type: string }>): Promise<Page> {
  const b = await browser();
  const page = await b.newPage({ viewport: { width: 64, height: 64 } });
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    try {
      if (path === "/" || path === "/index.html") return route.fulfill({ body: PAGE, contentType: "text/html" });
      if (path === "/renderer.js") return route.fulfill({ body: await readFile(RENDERER_JS), contentType: "text/javascript" });
      if (path.startsWith("/three/")) {
        const p = resolve(THREE_DIR, "." + path.slice("/three".length));
        if (!p.startsWith(THREE_DIR)) return route.fulfill({ status: 403 });
        return route.fulfill({ body: await readFile(p), contentType: "text/javascript" });
      }
      const f = files.get(path);
      if (f) return route.fulfill({ body: f.body, contentType: f.type });
      return route.fulfill({ status: 404 });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => (window as unknown as { __decorate3dReady?: boolean }).__decorate3dReady === true, null, { timeout: 60_000 });
  return page;
}

const dataUrlToBuffer = (d: string) => Buffer.from(d.slice(d.indexOf(",") + 1), "base64");

export async function render3d(req: RenderRequest): Promise<RenderResult> {
  const t = Date.now();
  if (idle) clearTimeout(idle);
  const files = new Map<string, { body: Buffer; type: string }>();
  for (const [k, v] of Object.entries(req.meshes)) files.set(`/mesh/${encodeURIComponent(k)}.glb`, { body: v, type: "model/gltf-binary" });
  if (req.background) files.set("/background", { body: req.background, type: "image/jpeg" });
  const spec = {
      width: req.width,
      height: req.height,
      background: req.background ? `${ORIGIN}/background` : undefined,
      camera: req.camera,
      lights: req.lights,
      receivers: req.receivers,
      idPass: req.idPass,
      shadowMap: req.shadowMap,
      instances: req.instances.map((i) => ({ ...i, mesh: `${ORIGIN}/mesh/${encodeURIComponent(i.mesh)}.glb` })),
  };
  type Out = { image: string; ids: Record<string, number> | null; idImage: string | null; screen: RenderResult["screen"] };
  const b = backend();
  if (b) {
    const out = (await b.render(spec, files, { threeDir: THREE_DIR, rendererJs: RENDERER_JS, page: PAGE, origin: ORIGIN })) as Out;
    return { image: dataUrlToBuffer(out.image), ids: out.ids, idImage: out.idImage ? dataUrlToBuffer(out.idImage) : null, screen: out.screen, ms: Date.now() - t };
  }
  const page = await openPage(files);
  try {
    const out = (await page.evaluate((s) => (window as unknown as { __decorate3d: { render: (x: unknown) => Promise<unknown> } }).__decorate3d.render(s), spec)) as {
      image: string;
      ids: Record<string, number> | null;
      idImage: string | null;
      screen: RenderResult["screen"];
    };
    return { image: dataUrlToBuffer(out.image), ids: out.ids, idImage: out.idImage ? dataUrlToBuffer(out.idImage) : null, screen: out.screen, ms: Date.now() - t };
  } finally {
    await page.close().catch(() => {});
    idle = setTimeout(() => void closeRenderer(), 120_000);
    idle.unref?.();
  }
}

/** Six standard views of one product mesh (same geometry, different cameras). */
export const PRODUCT_VIEWS = [
  { name: "front", azimuthDeg: 0, elevationDeg: 8 },
  { name: "three_quarter", azimuthDeg: 40, elevationDeg: 15 },
  { name: "right", azimuthDeg: 90, elevationDeg: 8 },
  { name: "rear", azimuthDeg: 180, elevationDeg: 8 },
  { name: "left", azimuthDeg: 270, elevationDeg: 8 },
  { name: "elevated", azimuthDeg: 25, elevationDeg: 55 },
] as const;

export async function renderProductViews(glb: Buffer, size = 512): Promise<{ name: string; png: Buffer }[]> {
  const out: { name: string; png: Buffer }[] = [];
  for (const v of PRODUCT_VIEWS) {
    const r = await render3d({
      width: size,
      height: size,
      camera: { kind: "orbit", azimuthDeg: v.azimuthDeg, elevationDeg: v.elevationDeg, fovDeg: 30 },
      // neutral studio light (white key, grey ground bounce): the sheet shows the material as photographed
      lights: { keyDir: [0.5, 0.9, 0.7], keyIntensity: 1.5, keyColor: "#ffffff", sky: "#ffffff", ground: "#9a9a9a", hemiIntensity: 1.0, topIntensity: 0.25, envIntensity: 0.6 },
      receivers: [{ kind: "floor", y: 0, opacity: 0.3 }],
      instances: [{ id: "p", mesh: "p", position: [0, 0, 0] }],
      meshes: { p: glb },
    });
    out.push({ name: v.name, png: r.image });
  }
  return out;
}

export const _paths = { THREE_DIR, RENDERER_JS, join };

/**
 * Readiness of the 3-D renderer, checked by actually rendering a tiny empty scene (browser start, three.js modules,
 * WebGL context). A success is remembered for 10 minutes; a failure is re-checked on every call.
 */
let readyAt = 0;
export async function rendererStatus(): Promise<{ ok: boolean; backend: string; detail: string | null; reason?: string }> {
  const name = backend() ? "Electron (offscreen Chromium)" : "headless Chromium";
  if (Date.now() - readyAt < 600_000) return { ok: true, backend: name, detail: launchedWith };
  if (!existsSync(RENDERER_JS)) return { ok: false, backend: name, detail: null, reason: `renderer script missing (${RENDERER_JS})` };
  if (!existsSync(join(THREE_DIR, "build", "three.module.js"))) return { ok: false, backend: name, detail: null, reason: `three.js modules missing (${THREE_DIR})` };
  try {
    const r = await Promise.race([
      render3d({ width: 8, height: 8, camera: { kind: "orbit", azimuthDeg: 0, elevationDeg: 0 }, instances: [], meshes: {} }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("no answer within 90 s")), 90_000)),
    ]);
    if (!r.image.length) throw new Error("empty test image");
    readyAt = Date.now();
    return { ok: true, backend: name, detail: launchedWith };
  } catch (e) {
    const m = (e as Error).message.split("\n")[0]!.slice(0, 240);
    return { ok: false, backend: name, detail: launchedWith, reason: /webgl/i.test(m) ? `WebGL could not be initialised (${m})` : m };
  }
}
