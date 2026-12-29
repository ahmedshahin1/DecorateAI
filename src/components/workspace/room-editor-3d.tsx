"use client";
/**
 * Interactive 3-D room editor. The room photo is the backdrop; the camera is the photo's camera (same projection as
 * the renderer), and every piece is the product's validated 3-D model at its catalog size. Select a piece and drag it
 * across the floor (wall pieces slide along the wall), rotate it, duplicate or delete it; undo / redo. Constraints:
 * floor pieces stay on the floor, inside the back-wall width and in front of the wall; overlapping footprints are
 * flagged. "Save layout" stores the arrangement as a new version (duplicates / deletions change the quantities and so
 * the budget); the final picture comes from the normal 3-D render, which uses this layout.
 */
import { useCallback, useEffect, useRef, useState } from "react";

export type EditorPiece = { key: string; productId: string; itemKey: string; name: string; position: { x: number; y: number; z: number }; rotationY: number; dimsCm: { w: number; h: number; d: number }; support: string };
export type EditorInput = {
  versionId: string; background: string; W: number; H: number; focalPx: number; horizonY: number; cameraHeightCm: number; wallZcm: number; backWallWidthCm: number; nearZcm: number;
  light: { keyDir?: [number, number, number]; keyIntensity?: number; keyColor?: string; sky?: string; ground?: string; hemiIntensity?: number } | null;
  meshUrl: (itemKey: string) => string; pieces: EditorPiece[];
};
type L = { pick: string; glb: string; save: string; saving: string; undo: string; redo: string; rotL: string; rotR: string; dup: string; del: string; close: string; hint: string; overlap: string; outside: string; noSel: string; saved: string; pieces: string };

const footprint = (p: EditorPiece) => {
  const a = (p.rotationY * Math.PI) / 180;
  const hw = (Math.abs(Math.cos(a)) * p.dimsCm.w + Math.abs(Math.sin(a)) * p.dimsCm.d) / 200;
  const hd = (Math.abs(Math.sin(a)) * p.dimsCm.w + Math.abs(Math.cos(a)) * p.dimsCm.d) / 200;
  return { x0: p.position.x - hw, x1: p.position.x + hw, z0: p.position.z - hd, z1: p.position.z + hd };
};
export function overlaps(pieces: EditorPiece[]): Set<string> {
  const bad = new Set<string>();
  const floor = pieces.filter((p) => p.support === "floor");
  for (let i = 0; i < floor.length; i++)
    for (let j = i + 1; j < floor.length; j++) {
      const A = footprint(floor[i]!), B = footprint(floor[j]!);
      const ox = Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0), oz = Math.min(A.z1, B.z1) - Math.max(A.z0, B.z0);
      if (ox > 0.02 && oz > 0.02) bad.add(floor[i]!.key).add(floor[j]!.key);
    }
  return bad;
}
/** Keeps a piece in the room: inside the back-wall width, in front of the wall, not behind the camera's near floor. */
export function constrain(p: EditorPiece, inp: Pick<EditorInput, "wallZcm" | "backWallWidthCm" | "nearZcm">): EditorPiece {
  const f = footprint({ ...p, position: { x: 0, y: 0, z: 0 } }); // half extents around the origin
  const halfW = inp.backWallWidthCm / 200;
  const wallZ = -inp.wallZcm / 100;
  const xc = Math.max(-halfW + f.x1, Math.min(halfW - f.x1, p.position.x));
  let z = p.position.z;
  if (p.support === "wall") z = wallZ + p.dimsCm.d / 200 + 0.01;
  else z = Math.max(wallZ + f.z1, Math.min(-Math.max(0.3, inp.nearZcm / 100), z));
  const y = p.support === "floor" ? 0 : p.position.y;
  return { ...p, position: { x: +xc.toFixed(3), y: +y.toFixed(3), z: +z.toFixed(3) } };
}

export function RoomEditor3d({ input, labels: t, onSave, onClose, onExportGlb }: { input: EditorInput; labels: L; onSave: (pieces: EditorPiece[]) => Promise<void>; onClose: () => void; onExportGlb?: (glb: ArrayBuffer) => Promise<string | null> }) {
  const host = useRef<HTMLDivElement>(null);
  const [pieces, setPieces] = useState<EditorPiece[]>(input.pieces);
  const [past, setPast] = useState<EditorPiece[][]>([]);
  const [future, setFuture] = useState<EditorPiece[][]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const api = useRef<{ sync: (p: EditorPiece[], sel: string | null, bad: Set<string>) => void; glb: () => Promise<ArrayBuffer> } | null>(null);
  const piecesRef = useRef(pieces);
  piecesRef.current = pieces;
  const selRef = useRef(sel);
  selRef.current = sel;

  const commit = useCallback((next: EditorPiece[]) => {
    setPast((p) => [...p.slice(-49), piecesRef.current]);
    setFuture([]);
    setPieces(next);
  }, []);

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    (async () => {
      const THREE = await import("three");
      const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
      const { RoomEnvironment } = await import("three/addons/environments/RoomEnvironment.js");
      if (disposed || !host.current) return;
      const { W, H } = input;
      const cssW = host.current.clientWidth || 900;
      const scale = cssW / W;
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
      renderer.setSize(Math.round(W * scale), Math.round(H * scale));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "auto";
      renderer.domElement.dataset.testid = "editor-canvas";
      host.current.appendChild(renderer.domElement);
      const scene = new THREE.Scene();
      scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
      // Camera: the photo's own projection (focal length in px, horizon row, camera height) — as in the renderer.
      const cam = new THREE.PerspectiveCamera(50, W / H, 0.05, 80);
      cam.position.set(0, input.cameraHeightCm / 100, 0);
      cam.lookAt(0, input.cameraHeightCm / 100, -1);
      cam.updateMatrixWorld(true);
      const n = cam.near;
      cam.projectionMatrix.makePerspective((-(W / 2) / input.focalPx) * n, ((W / 2) / input.focalPx) * n, (input.horizonY / input.focalPx) * n, (-(H - input.horizonY) / input.focalPx) * n, n, cam.far);
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
      const L = input.light ?? {};
      scene.add(new THREE.HemisphereLight(new THREE.Color(L.sky ?? "#ffffff"), new THREE.Color(L.ground ?? "#8a7a68"), L.hemiIntensity ?? 0.9));
      const key = new THREE.DirectionalLight(new THREE.Color(L.keyColor ?? "#fff4e6"), L.keyIntensity ?? 1.6);
      const kd = new THREE.Vector3(...(L.keyDir ?? [0.4, 0.8, 0.45])).normalize();
      const centre = new THREE.Vector3(0, 0, -input.wallZcm / 200);
      key.position.copy(centre).addScaledVector(kd, 12);
      key.target.position.copy(centre);
      key.castShadow = true;
      key.shadow.mapSize.set(2048, 2048);
      const sc = key.shadow.camera as unknown as { left: number; right: number; top: number; bottom: number; near: number; far: number; updateProjectionMatrix: () => void };
      Object.assign(sc, { left: -8, right: 8, top: 8, bottom: -8, near: 0.5, far: 30 });
      sc.updateProjectionMatrix();
      scene.add(key, key.target);
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShadowMaterial({ opacity: 0.35 }));
      floor.rotation.x = -Math.PI / 2;
      floor.receiveShadow = true;
      scene.add(floor);
      const loader = new GLTFLoader();
      const proto = new Map<string, Promise<InstanceType<typeof THREE.Group>>>();
      const nodes = new Map<string, InstanceType<typeof THREE.Group>>();
      const boxes = new Map<string, InstanceType<typeof THREE.Box3Helper>>();
      const load = (itemKey: string) => {
        if (!proto.has(itemKey))
          proto.set(itemKey, loader.loadAsync(input.meshUrl(itemKey)).then((g) => {
            g.scene.traverse((o) => {
              const m = o as unknown as { isMesh?: boolean; castShadow: boolean; receiveShadow: boolean };
              if (m.isMesh) m.castShadow = m.receiveShadow = true;
            });
            return g.scene;
          }));
        return proto.get(itemKey)!;
      };
      let stale = 2; // drawn only after a change, not 60 times a second
      const sync = async (list: EditorPiece[], selected: string | null, bad: Set<string>) => {
        stale = 2;
        for (const [k, node] of nodes)
          if (!list.some((p) => p.key === k)) {
            scene.remove(node);
            nodes.delete(k);
            const b = boxes.get(k);
            if (b) scene.remove(b);
            boxes.delete(k);
          }
        for (const p of list) {
          let node = nodes.get(p.key);
          if (!node) {
            const src = await load(p.itemKey).catch(() => null);
            if (disposed || !src) continue;
            node = src.clone(true);
            node.userData.key = p.key;
            nodes.set(p.key, node);
            scene.add(node);
          }
          node.position.set(p.position.x, p.position.y, p.position.z);
          node.rotation.set(0, (p.rotationY * Math.PI) / 180, 0);
          node.updateMatrixWorld(true);
          const old = boxes.get(p.key);
          if (old) scene.remove(old);
          boxes.delete(p.key);
          if (p.key === selected || bad.has(p.key)) {
            const h = new THREE.Box3Helper(new THREE.Box3().setFromObject(node), new THREE.Color(bad.has(p.key) ? 0xd23b2b : 0xa4643e));
            boxes.set(p.key, h);
            scene.add(h);
          }
          stale = 2;
        }
      };
      // GLB of the arranged scene: the product models at their placed positions (metres, Y up; no room photo).
      const glb = async () => {
        const { GLTFExporter } = await import("three/addons/exporters/GLTFExporter.js");
        const root = new THREE.Group();
        root.name = "Decorate AI room layout";
        for (const p of piecesRef.current) {
          const n = nodes.get(p.key);
          if (!n) continue;
          const c = n.clone(true);
          c.name = p.name;
          root.add(c);
        }
        return (await new GLTFExporter().parseAsync(root, { binary: true })) as ArrayBuffer;
      };
      api.current = { sync: (l, s, b) => void sync(l, s, b), glb };
      await sync(piecesRef.current, null, overlaps(piecesRef.current));
      setReady(true);

      // Picking and dragging on the floor (or along the wall for wall pieces).
      const ray = new THREE.Raycaster();
      const ndc = new THREE.Vector2();
      let drag: { key: string; plane: InstanceType<typeof THREE.Plane>; offset: InstanceType<typeof THREE.Vector3>; start: EditorPiece[] } | null = null;
      const toNdc = (e: PointerEvent) => {
        const r = renderer.domElement.getBoundingClientRect();
        ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
        ray.setFromCamera(ndc, cam);
      };
      const down = (e: PointerEvent) => {
        toNdc(e);
        const hits = ray.intersectObjects([...nodes.values()], true);
        let key: string | null = null;
        for (const h of hits) {
          let o: { parent: unknown; userData: { key?: string } } | null = h.object as unknown as { parent: unknown; userData: { key?: string } };
          while (o && !o.userData.key) o = o.parent as typeof o;
          if (o?.userData.key) {
            key = o.userData.key;
            break;
          }
        }
        setSel(key);
        if (!key) return;
        const p = piecesRef.current.find((x) => x.key === key)!;
        const plane = p.support === "wall" ? new THREE.Plane(new THREE.Vector3(0, 0, 1), -p.position.z) : new THREE.Plane(new THREE.Vector3(0, 1, 0), -p.position.y);
        const hit = new THREE.Vector3();
        if (!ray.ray.intersectPlane(plane, hit)) return;
        drag = { key, plane, offset: new THREE.Vector3(p.position.x, p.position.y, p.position.z).sub(hit), start: piecesRef.current };
        renderer.domElement.setPointerCapture(e.pointerId);
      };
      const move = (e: PointerEvent) => {
        if (!drag) return;
        toNdc(e);
        const hit = new THREE.Vector3();
        if (!ray.ray.intersectPlane(drag.plane, hit)) return;
        hit.add(drag.offset);
        const d = drag;
        setPieces((list) => list.map((p) => (p.key === d.key ? constrain({ ...p, position: { x: hit.x, y: p.support === "wall" ? hit.y : p.position.y, z: p.support === "wall" ? p.position.z : hit.z } }, input) : p)));
      };
      const up = () => {
        if (drag && drag.start !== piecesRef.current) {
          const start = drag.start;
          setPast((p) => [...p.slice(-49), start]);
          setFuture([]);
        }
        drag = null;
      };
      renderer.domElement.addEventListener("pointerdown", down);
      renderer.domElement.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      let raf = 0;
      const tick = () => {
        if (stale > 0) {
          stale--;
          renderer.render(scene, cam);
        }
        raf = requestAnimationFrame(tick);
      };
      tick();
      cleanup = () => {
        cancelAnimationFrame(raf);
        renderer.domElement.removeEventListener("pointerdown", down);
        renderer.domElement.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        renderer.dispose();
        renderer.domElement.remove();
        api.current = null;
      };
    })().catch((e) => setMsg((e as Error).message));
    return () => {
      disposed = true;
      cleanup();
    };
  }, [input]);

  const bad = overlaps(pieces);
  useEffect(() => {
    api.current?.sync(pieces, sel, overlaps(pieces));
  }, [pieces, sel, ready]);
  // Opened from the buttons under the picture: bring the whole editor into view.
  const panel = useRef<HTMLDivElement>(null);
  // Braces matter: newer Chromium returns a Promise from scrollIntoView, and React would call it as the clean-up.
  useEffect(() => {
    void panel.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, []);
  const selected = pieces.find((p) => p.key === sel) ?? null;
  const rotate = (deg: number) => selected && commit(pieces.map((p) => (p.key === sel ? constrain({ ...p, rotationY: (((p.rotationY + deg) % 360) + 360) % 360 }, input) : p)));
  const duplicate = () => {
    if (!selected) return;
    const copy = constrain({ ...selected, key: `${selected.itemKey}#new${Date.now()}`, position: { ...selected.position, x: selected.position.x + selected.dimsCm.w / 100 + 0.1 } }, input);
    commit([...pieces, copy]);
    setSel(copy.key);
  };
  const remove = () => {
    if (!selected) return;
    commit(pieces.filter((p) => p.key !== sel));
    setSel(null);
  };
  const undo = () => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setFuture((f) => [pieces, ...f]);
    setPast(past.slice(0, -1));
    setPieces(prev);
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setPast((p) => [...p, pieces]);
    setFuture(future.slice(1));
    setPieces(next);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") (e.shiftKey ? redo : undo)();
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") redo();
      else if (e.key === "Delete" || e.key === "Backspace") remove();
      else if (e.key.toLowerCase() === "r") rotate(e.shiftKey ? -15 : 15);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });
  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      await onSave(pieces);
      setMsg(t.saved);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const exportGlb = async () => {
    if (!api.current || !onExportGlb) return;
    try {
      const file = await onExportGlb(await api.current.glb());
      if (file) setMsg(file);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <div ref={panel} className="panel scroll-mt-20 overflow-hidden" data-testid="room-editor">
      {/* Fits the window on short screens (e.g. 1366×768 laptops): never taller than the window minus the header
          and toolbar, same aspect ratio as the photo, centred. */}
      <div className="relative mx-auto" style={{ aspectRatio: `${input.W} / ${input.H}`, width: `min(100%, calc((100vh - 140px) * ${input.W / input.H}))`, backgroundImage: `url(${input.background})`, backgroundSize: "cover", backgroundPosition: "center" }}>
        <div ref={host} className="absolute inset-0" />
      </div>
      <div className="flex flex-wrap items-center gap-2 p-3 text-xs">
        <button className="btn btn-ghost btn-sm" onClick={undo} disabled={!past.length} data-testid="editor-undo">{t.undo}</button>
        <button className="btn btn-ghost btn-sm" onClick={redo} disabled={!future.length} data-testid="editor-redo">{t.redo}</button>
        <span className="mx-1 h-5 w-px bg-line" />
        {/* Small pieces are hard to click in the picture: they can also be picked by name. */}
        <select className="input h-8 w-44 py-0 text-xs" value={sel ?? ""} onChange={(e) => setSel(e.target.value || null)} aria-label={t.pick} data-testid="editor-pick">
          <option value="">{t.pick}</option>
          {pieces.map((p, i) => <option key={p.key} value={p.key}>{i + 1}. {p.name}</option>)}
        </select>
        <button className="btn btn-ghost btn-sm" onClick={() => rotate(-15)} disabled={!selected} data-testid="editor-rotl">{t.rotL}</button>
        <button className="btn btn-ghost btn-sm" onClick={() => rotate(15)} disabled={!selected} data-testid="editor-rotr">{t.rotR}</button>
        <button className="btn btn-ghost btn-sm" onClick={duplicate} disabled={!selected} data-testid="editor-dup">{t.dup}</button>
        <button className="btn btn-ghost btn-sm" onClick={remove} disabled={!selected} data-testid="editor-del">{t.del}</button>
        <span className="text-muted" data-testid="editor-selected">{selected ? `${selected.name} · ${Math.round(selected.rotationY)}° · x ${selected.position.x.toFixed(2)} m, ${(-selected.position.z).toFixed(2)} m` : t.noSel}</span>
        <span className="ms-auto text-muted" data-testid="editor-count">{pieces.length} {t.pieces}</span>
        <button className="btn btn-primary btn-sm" onClick={() => void save()} disabled={saving} data-testid="editor-save">{saving ? t.saving : t.save}</button>
        {onExportGlb && <button className="btn btn-ghost btn-sm" onClick={() => void exportGlb()} disabled={!ready} data-testid="editor-glb">{t.glb}</button>}
        <button className="btn btn-ghost btn-sm" onClick={onClose}>{t.close}</button>
      </div>
      <div className="space-y-1 px-3 pb-3 text-xs">
        <p className="text-muted">{t.hint}</p>
        {bad.size > 0 && <p className="text-danger" data-testid="editor-overlap">{t.overlap}: {[...new Set(pieces.filter((p) => bad.has(p.key)).map((p) => p.name))].join(", ")}</p>}
        {msg && <p role="status" data-testid="editor-msg">{msg}</p>}
        {!ready && !msg && <p className="text-muted">…</p>}
      </div>
    </div>
  );
}

/** Builds the editor input from a rendered version's metadata (null when the version has no 3-D render to edit). */
export function editorInputFrom(cur: { id: string; source_image_url: string | null; image_meta: unknown; scene_edits?: { instances: { productId: string; position: { x: number; y: number; z: number }; rotationY: number; support?: string }[] } | null; items: { product_id: string | null; name_snapshot: string; quantity: number }[] }): EditorInput | null {
  const meta = cur.image_meta as { fidelity?: string; placement?: { geometry?: Record<string, number>; scene_instances?: { instanceId: string; productId: string; itemKey: string; name: string; position: { x: number; y: number; z: number }; rotation: { y: number }; dimsCm: { w: number; h: number; d: number }; supportSurface: string }[]; render3d?: { light?: EditorInput["light"]; meshes?: Record<string, { path?: string }> } } } | null;
  const g = meta?.placement?.geometry;
  const inst = meta?.placement?.scene_instances;
  if (meta?.fidelity !== "render_3d" || !g?.focal_px || !g.width || !inst?.length || !cur.source_image_url) return null;
  const inDesign = new Set(cur.items.map((i) => i.product_id));
  const templates = new Map(inst.filter((s) => inDesign.has(s.productId)).map((s) => [s.productId, s]));
  let pieces: EditorPiece[];
  const edits = cur.scene_edits?.instances?.filter((e) => templates.has(e.productId));
  if (edits?.length) {
    pieces = edits.map((e, i) => {
      const s = templates.get(e.productId)!;
      return { key: `${s.itemKey}#e${i}`, productId: e.productId, itemKey: s.itemKey, name: s.name, position: e.position, rotationY: e.rotationY, dimsCm: s.dimsCm, support: e.support ?? s.supportSurface };
    });
  } else {
    pieces = inst.filter((s) => inDesign.has(s.productId)).map((s) => ({ key: s.instanceId, productId: s.productId, itemKey: s.itemKey, name: s.name, position: s.position, rotationY: s.rotation.y, dimsCm: s.dimsCm, support: s.supportSurface }));
  }
  return {
    versionId: cur.id, background: cur.source_image_url, W: g.width, H: g.height!, focalPx: g.focal_px, horizonY: g.horizon_y_exact ?? g.horizon_y!, cameraHeightCm: g.camera_height_exact_cm ?? g.camera_height_cm!,
    wallZcm: g.wall_distance_cm!, backWallWidthCm: g.back_wall_width_cm!, nearZcm: g.near_z_cm ?? 100, light: meta.placement?.render3d?.light ?? null,
    meshUrl: (itemKey) => `/api/files/mesh/${cur.id}?item=${itemKey}`, pieces,
  };
}
