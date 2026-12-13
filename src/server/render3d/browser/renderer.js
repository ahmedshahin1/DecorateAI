// Decorate 3-D scene renderer (runs in a browser: headless Chromium on the server, or the app's 3-D viewer).
// Three.js (MIT) — real geometry, perspective camera, PBR materials, shadow maps, depth testing.
//
// Units: metres. World: +Y up; the room camera stands at (0, cameraHeight, 0) and looks down -Z (into the room).
// A product mesh (GLB) has its ground origin at the centre of its base and its front facing +Z, so rotationY = 0
// faces the camera.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const loader = new GLTFLoader();
const cache = new Map();
async function loadMesh(url) {
  if (!cache.has(url)) cache.set(url, loader.loadAsync(url).then((g) => g.scene));
  return (await cache.get(url)).clone(true);
}
async function loadTexture(url) {
  const t = await new THREE.TextureLoader().loadAsync(url);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Room camera: pinhole with a vertical image plane, principal point at (W/2, horizonY), focal length in px. */
function roomCamera(c, W, H) {
  const cam = new THREE.PerspectiveCamera(50, W / H, 0.05, 60);
  cam.position.set(0, c.heightCm / 100, 0);
  cam.lookAt(0, c.heightCm / 100, -1);
  cam.updateMatrixWorld(true);
  const n = cam.near;
  const left = (-(W / 2) / c.focalPx) * n, right = ((W / 2) / c.focalPx) * n;
  const top = (c.horizonY / c.focalPx) * n, bottom = (-(H - c.horizonY) / c.focalPx) * n;
  cam.projectionMatrix.makePerspective(left, right, top, bottom, n, cam.far);
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
  cam.updateProjectionMatrix = () => {}; // keep the calibrated projection
  return cam;
}

/** Orbit camera for product views: azimuth 0 = front (+Z), 90 = the product's right side, elevation in degrees. */
function orbitCamera(c, W, H, box) {
  const cam = new THREE.PerspectiveCamera(c.fovDeg ?? 30, W / H, 0.01, 50);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  const radius = size.length() / 2;
  const dist = (radius / Math.sin(THREE.MathUtils.degToRad((c.fovDeg ?? 30) / 2))) * 1.05;
  const az = THREE.MathUtils.degToRad(c.azimuthDeg ?? 0), el = THREE.MathUtils.degToRad(c.elevationDeg ?? 10);
  cam.position.set(centre.x + dist * Math.cos(el) * Math.sin(az), centre.y + dist * Math.sin(el), centre.z + dist * Math.cos(el) * Math.cos(az));
  cam.lookAt(centre);
  return cam;
}

function shadowCatcher(kind, spec) {
  const mat = new THREE.ShadowMaterial({ opacity: spec.opacity ?? 0.42, color: new THREE.Color(spec.color ?? "#1d140c") });
  const geo = new THREE.PlaneGeometry(spec.size ?? 40, spec.size ?? 40);
  const m = new THREE.Mesh(geo, mat);
  if (kind === "floor") {
    m.rotation.x = -Math.PI / 2;
    m.position.y = spec.y ?? 0;
  } else {
    m.position.z = spec.z;
    m.position.y = (spec.size ?? 40) / 2;
  }
  m.receiveShadow = true;
  m.renderOrder = -1;
  return m;
}

function setupShadow(light, extent, mapSize, radius) {
  light.castShadow = true;
  light.shadow.mapSize.set(mapSize, mapSize);
  const s = light.shadow.camera;
  s.left = -extent; s.right = extent; s.top = extent; s.bottom = -extent; s.near = 0.1; s.far = 40;
  light.shadow.bias = -0.0004;
  light.shadow.normalBias = 0.01;
  light.shadow.radius = radius;
}

/**
 * spec: { width, height, background?: url, camera: {kind:"room"|"orbit", ...}, lights, receivers: [], instances: [],
 *         idPass?: boolean }
 * returns { image: dataURL (PNG, RGBA when no background), ids?: {id: pixelCount}, idImage?: dataURL }
 */
export async function render(spec) {
  const W = spec.width, H = spec.height;
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping; // the room photo's pixels stay exactly as photographed
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  let bgTex = null;
  if (spec.background) {
    bgTex = await loadTexture(spec.background);
    scene.background = bgTex;
    // Image-based light from the room photo itself: colour-consistent ambient and reflections.
    const eq = bgTex.clone();
    eq.mapping = THREE.EquirectangularReflectionMapping;
    eq.needsUpdate = true;
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromEquirectangular(eq).texture;
    scene.environmentIntensity = spec.lights?.envIntensity ?? 0.55;
  } else if (spec.lights?.studioEnv !== false) {
    const { RoomEnvironment } = await import("three/addons/environments/RoomEnvironment.js");
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = spec.lights?.envIntensity ?? 0.6;
  }

  // Instances
  const root = new THREE.Group();
  scene.add(root);
  const objects = [];
  for (const inst of spec.instances ?? []) {
    const obj = await loadMesh(inst.mesh);
    obj.position.set(...(inst.position ?? [0, 0, 0]));
    obj.rotation.set(THREE.MathUtils.degToRad(inst.rotationX ?? 0), THREE.MathUtils.degToRad(inst.rotationY ?? 0), THREE.MathUtils.degToRad(inst.rotationZ ?? 0));
    if (inst.scale) obj.scale.setScalar(inst.scale);
    obj.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        if (o.material) {
          o.material.side = THREE.FrontSide;
          if (inst.roughness != null) o.material.roughness = inst.roughness;
          if (inst.metalness != null) o.material.metalness = inst.metalness;
          o.material.envMapIntensity = 1;
        }
      }
    });
    obj.userData.id = inst.id;
    root.add(obj);
    objects.push(obj);
  }
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const camera = spec.camera.kind === "room" ? roomCamera(spec.camera, W, H) : orbitCamera(spec.camera, W, H, box.isEmpty() ? new THREE.Box3(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5)) : box);

  // Lights: hemisphere (sky/floor bounce), key (shadow-casting sun/window light), soft overhead (contact shadows).
  const L = spec.lights ?? {};
  scene.add(new THREE.HemisphereLight(new THREE.Color(L.sky ?? "#ffffff"), new THREE.Color(L.ground ?? "#8a7a68"), L.hemiIntensity ?? 0.9));
  const centre = box.isEmpty() ? new THREE.Vector3(0, 0, -3) : box.getCenter(new THREE.Vector3());
  const extent = box.isEmpty() ? 4 : Math.max(2, box.getSize(new THREE.Vector3()).length());
  const key = new THREE.DirectionalLight(new THREE.Color(L.keyColor ?? "#fff4e6"), L.keyIntensity ?? 1.6);
  const kd = new THREE.Vector3(...(L.keyDir ?? [0.4, 0.8, 0.45])).normalize();
  key.position.copy(centre).addScaledVector(kd, 12);
  key.target.position.copy(centre);
  setupShadow(key, extent, spec.shadowMap ?? 2048, 4);
  scene.add(key, key.target);
  // Near-vertical soft light: darkens the floor right under and around each piece (contact / ambient occlusion
  // from the real geometry, not a painted ellipse).
  const top = new THREE.DirectionalLight(0xffffff, L.topIntensity ?? 0.35);
  // tilted slightly AWAY from the back wall (towards the camera): a wall-mounted piece never throws this light's
  // shadow down the wall behind it (a near-parallel ray would draw a long column); floor contact barely moves
  top.position.copy(centre).add(new THREE.Vector3(0, 12, -0.3));
  top.target.position.copy(centre);
  setupShadow(top, extent, Math.max(512, (spec.shadowMap ?? 2048) / 2), 10);
  // This light is for floor contact only: its shadow frustum stops 15 cm before the back wall (its camera's "up" is
  // +z, towards the viewer, so "bottom" is the wall side). Grazing the wall, its coarse shadow map would print
  // stripes below wall-mounted pieces.
  const wallR = (spec.receivers ?? []).find((r) => r.kind === "wall");
  if (wallR && centre.z > wallR.z) {
    top.shadow.camera.bottom = -Math.min(extent, Math.max(0.2, centre.z - wallR.z - 0.15));
    top.shadow.camera.updateProjectionMatrix();
  }
  scene.add(top, top.target);
  if (L.fillIntensity) {
    const fill = new THREE.DirectionalLight(0xffffff, L.fillIntensity);
    fill.position.set(-kd.x * 10, 6, 10);
    scene.add(fill);
  }

  for (const r of spec.receivers ?? []) scene.add(shadowCatcher(r.kind, r));

  renderer.render(scene, camera);
  const image = canvas.toDataURL("image/png");

  // ID pass: each instance in a flat colour, no background/shadows → visible pixels per instance (count + occlusion).
  let ids = null, idImage = null;
  if (spec.idPass) {
    scene.background = null;
    scene.environment = null;
    const keep = [];
    scene.traverse((o) => { if (o.isLight || (o.isMesh && o.material?.isShadowMaterial)) keep.push(o); });
    keep.forEach((o) => (o.visible = false));
    objects.forEach((obj, i) => {
      const k = i + 1, r = (k * 53) & 255, g = (k * 97 + 40) & 255, bl = (k * 151 + 80) & 255;
      const c = new THREE.Color().setRGB(r / 255, g / 255, bl / 255, THREE.LinearSRGBColorSpace);
      obj.userData.idColor = (r << 16) | (g << 8) | bl;
      obj.traverse((o) => { if (o.isMesh) o.material = new THREE.MeshBasicMaterial({ color: c }); });
    });
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const px = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    ids = {};
    const byColor = new Map(objects.map((o) => [o.userData.idColor, o.userData.id]));
    for (let i = 0; i < W * H; i++) {
      if (px[i * 4 + 3] < 128) continue;
      const hex = (px[i * 4] << 16) | (px[i * 4 + 1] << 8) | px[i * 4 + 2];
      const id = byColor.get(hex);
      if (id !== undefined) ids[id] = (ids[id] ?? 0) + 1;
    }
    idImage = canvas.toDataURL("image/png");
  }
  // Projected screen box per instance (for layout validation).
  const screen = {};
  for (const obj of objects) {
    const b = new THREE.Box3().setFromObject(obj);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
      const p = new THREE.Vector3(x, y, z).project(camera);
      const sx = ((p.x + 1) / 2) * W, sy = ((1 - p.y) / 2) * H;
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
    }
    screen[obj.userData.id] = { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
  }
  renderer.dispose();
  return { image, ids, idImage, screen };
}

window.__decorate3d = { render };
window.__decorate3dReady = true;
