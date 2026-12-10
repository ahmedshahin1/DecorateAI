"use client";
/**
 * Rotatable preview of a reconstructed catalog product (GLB): drag to turn, scroll to zoom. Three.js is loaded only
 * when a viewer is opened.
 */
import { useEffect, useRef, useState } from "react";

export function MeshViewer({ url, label }: { url: string; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");
      const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
      const { RoomEnvironment } = await import("three/addons/environments/RoomEnvironment.js");
      if (disposed || !host.current) return;
      const size = Math.min(360, host.current.clientWidth || 360);
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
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
      obj.traverse((o) => {
        if ((o as { isMesh?: boolean }).isMesh) o.castShadow = true;
      });
      scene.add(obj);
      const box = new THREE.Box3().setFromObject(obj);
      const s = box.getSize(new THREE.Vector3());
      const c = box.getCenter(new THREE.Vector3());
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.ShadowMaterial({ opacity: 0.25 }));
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      scene.add(ground);
      const r = Math.max(s.x, s.y, s.z);
      const camera = new THREE.PerspectiveCamera(30, 1, r / 100, r * 50);
      camera.position.set(c.x + r * 1.6, c.y + r * 0.8, c.z + r * 2.2);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(c);
      controls.autoRotate = true;
      controls.autoRotateSpeed = 1.2;
      controls.enableDamping = true;
      controls.update();
      let raf = 0;
      const tick = () => {
        controls.update();
        renderer.render(scene, camera);
        raf = requestAnimationFrame(tick);
      };
      tick();
      cleanup = () => {
        cancelAnimationFrame(raf);
        controls.dispose();
        renderer.dispose();
        renderer.domElement.remove();
      };
    })().catch((e) => setError((e as Error).message));
    return () => {
      disposed = true;
      cleanup();
    };
  }, [url]);
  return (
    <div className="mt-1" data-testid="mesh-viewer">
      <div ref={host} role="img" aria-label={label} className="w-full max-w-[360px] rounded border border-line bg-paper" />
      {error && <p className="text-danger">{error}</p>}
    </div>
  );
}
