"use client";
/**
 * Interactive preview of a reconstructed catalog product (GLB): drag to turn, scroll to zoom, textured or wireframe,
 * fixed front / side / top / three-quarter views. Three.js is loaded only when a viewer is opened.
 */
import { useEffect, useRef, useState } from "react";

export type MeshView = "iso" | "front" | "side" | "top";
type Ctl = { setView: (v: MeshView) => void; setWire: (w: boolean) => void; setSpin: (s: boolean) => void };

export function MeshViewer({ url, label, size: want = 360, controls: showControls = false }: { url: string; label: string; size?: number; controls?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const ctl = useRef<Ctl | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [wire, setWire] = useState(false);
  const [view, setView] = useState<MeshView>("iso");
  const [spin, setSpin] = useState(!showControls);
  const [dims, setDims] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    setReady(false);
    setError(null);
    (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");
      const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
      const { RoomEnvironment } = await import("three/addons/environments/RoomEnvironment.js");
      if (disposed || !host.current) return;
      const size = Math.min(want, host.current.clientWidth || want);
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
      renderer.setSize(size, size);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.shadowMap.enabled = true;
      host.current.appendChild(renderer.domElement);
      const scene = new THREE.Scene();
      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7a68, 0.8));
      const key = new THREE.DirectionalLight(0xfff4e6, 1.4);
      key.position.set(2, 4, 3);
      key.castShadow = true;
      scene.add(key);
      const gltf = await new GLTFLoader().loadAsync(url);
      if (disposed) return;
      const obj = gltf.scene;
      const mats: { wireframe: boolean }[] = [];
      obj.traverse((o) => {
        const m = o as unknown as { isMesh?: boolean; castShadow: boolean; material: { wireframe: boolean } | { wireframe: boolean }[] };
        if (m.isMesh) {
          m.castShadow = true;
          for (const x of Array.isArray(m.material) ? m.material : [m.material]) mats.push(x);
        }
      });
      scene.add(obj);
      const box = new THREE.Box3().setFromObject(obj);
      const s = box.getSize(new THREE.Vector3());
      const c = box.getCenter(new THREE.Vector3());
      // GLB units are metres (the pipeline scales models to the catalog size).
      setDims(`W ${Math.round(s.x * 100)} × D ${Math.round(s.z * 100)} × H ${Math.round(s.y * 100)} cm`);
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.ShadowMaterial({ opacity: 0.25 }));
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = box.min.y;
      ground.receiveShadow = true;
      scene.add(ground);
      const r = Math.max(s.x, s.y, s.z);
      const camera = new THREE.PerspectiveCamera(30, 1, r / 100, r * 50);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(c);
      controls.enableDamping = true;
      const place = (v: MeshView) => {
        const d = r * 2.9;
        const pos = v === "front" ? [0, 0, d] : v === "side" ? [d, 0, 0] : v === "top" ? [0, d, 0.001] : [r * 1.6, r * 0.8, r * 2.2];
        camera.position.set(c.x + pos[0]!, c.y + pos[1]!, c.z + pos[2]!);
        controls.target.copy(c);
        controls.update();
      };
      let stale = 2;
      const draw = () => {
        stale = 2;
      };
      place("iso");
      controls.autoRotate = !showControls;
      controls.autoRotateSpeed = 1.2;
      ctl.current = {
        setView: (v) => {
          controls.autoRotate = false;
          place(v);
        },
        setWire: (w) => {
          mats.forEach((m) => (m.wireframe = w));
          draw();
        },
        setSpin: (sp) => (controls.autoRotate = sp),
      };
      // Drawn only when something moved: on a computer without a graphics card a constant 60 pictures a second made the whole page slow.
      controls.addEventListener("change", draw);
      let raf = 0;
      const tick = () => {
        controls.update(); // calls draw() while the view still turns
        if (stale > 0) {
          stale--;
          renderer.render(scene, camera);
        }
        raf = requestAnimationFrame(tick);
      };
      tick();
      setReady(true);
      cleanup = () => {
        cancelAnimationFrame(raf);
        controls.dispose();
        renderer.dispose();
        renderer.domElement.remove();
        ctl.current = null;
      };
    })().catch((e) => setError((e as Error).message));
    return () => {
      disposed = true;
      cleanup();
    };
  }, [url, want, showControls]);
  useEffect(() => {
    ctl.current?.setWire(wire);
  }, [wire, ready]);
  useEffect(() => {
    ctl.current?.setSpin(spin);
  }, [spin, ready]);
  const pick = (v: MeshView) => {
    setView(v);
    setSpin(false);
    ctl.current?.setView(v);
  };
  return (
    <div className="mt-1" data-testid="mesh-viewer" data-ready={ready ? "1" : "0"}>
      <div ref={host} role="img" aria-label={label} className="w-full rounded border border-line bg-paper" style={{ maxWidth: want }} />
      {showControls && (
        <div className="mt-2 flex flex-wrap items-center gap-1 text-xs">
          {(["iso", "front", "side", "top"] as const).map((v) => (
            <button key={v} type="button" className={`btn btn-sm ${view === v && !spin ? "btn-primary" : "btn-ghost"}`} onClick={() => pick(v)} data-testid={`view-${v}`}>
              {v === "iso" ? "3/4" : v}
            </button>
          ))}
          <button type="button" className={`btn btn-sm ${wire ? "btn-primary" : "btn-ghost"}`} onClick={() => setWire(!wire)} data-testid="view-wire" aria-pressed={wire}>
            wireframe
          </button>
          <button type="button" className={`btn btn-sm ${spin ? "btn-primary" : "btn-ghost"}`} onClick={() => setSpin(!spin)} aria-pressed={spin}>
            turn
          </button>
          {dims && <span className="text-muted" data-testid="mesh-dims">{dims}</span>}
        </div>
      )}
      {error && <p className="text-danger">{error}</p>}
    </div>
  );
}
