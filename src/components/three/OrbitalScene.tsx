import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

interface OrbitalSceneProps {
  /** Scroll progress 0..1 for landing page cinematic camera sweep */
  scrollProgress?: number;
  /** Compact interactive mode for dashboard/experiment view */
  variant?: 'hero' | 'compact';
  className?: string;
}

/**
 * Generates a detailed procedural equirectangular Earth texture (ocean, continents,
 * elevation relief, and subtle illuminated city clusters) with zero external 404s.
 */
function createProceduralEarthTextures(maxAnisotropy: number) {
  const w = 1024;
  const h = 512;

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = w;
  albedoCanvas.height = h;
  const ctx = albedoCanvas.getContext('2d')!;

  // Deep orbital ocean gradient with sunlit Atlantic/Indian ocean tonal range
  const oceanGrad = ctx.createLinearGradient(0, 0, 0, h);
  oceanGrad.addColorStop(0, '#1B436E');
  oceanGrad.addColorStop(0.18, '#0F325C');
  oceanGrad.addColorStop(0.5, '#133F72');
  oceanGrad.addColorStop(0.82, '#0F325C');
  oceanGrad.addColorStop(1, '#234C75');
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(0, 0, w, h);

  // Stylized macro-continental landforms (Eurasia, India/South Asia, Africa, Americas, Australia)
  const continents: Array<Array<[number, number]>> = [
    // India & South Asia focus
    [
      [0.64, 0.32], [0.70, 0.30], [0.76, 0.36], [0.74, 0.45],
      [0.70, 0.52], [0.67, 0.46], [0.63, 0.40],
    ],
    // Eurasia / Siberia
    [
      [0.48, 0.22], [0.60, 0.17], [0.78, 0.18], [0.89, 0.24],
      [0.85, 0.35], [0.73, 0.34], [0.60, 0.32], [0.49, 0.30],
    ],
    // Africa
    [
      [0.46, 0.35], [0.57, 0.36], [0.61, 0.46], [0.57, 0.62],
      [0.52, 0.68], [0.47, 0.56], [0.44, 0.44],
    ],
    // Americas
    [
      [0.14, 0.22], [0.26, 0.20], [0.31, 0.32], [0.27, 0.44],
      [0.33, 0.55], [0.29, 0.72], [0.24, 0.66], [0.21, 0.48], [0.15, 0.36],
    ],
    // Australia
    [
      [0.79, 0.62], [0.88, 0.60], [0.91, 0.69], [0.84, 0.73], [0.78, 0.69],
    ],
  ];

  // Bump canvas
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = w;
  bumpCanvas.height = h;
  const bCtx = bumpCanvas.getContext('2d')!;
  bCtx.fillStyle = '#181818';
  bCtx.fillRect(0, 0, w, h);

  continents.forEach((poly) => {
    ctx.beginPath();
    bCtx.beginPath();
    poly.forEach(([nx, ny], i) => {
      const px = nx * w;
      const py = ny * h;
      if (i === 0) {
        ctx.moveTo(px, py);
        bCtx.moveTo(px, py);
      } else {
        ctx.lineTo(px, py);
        bCtx.lineTo(px, py);
      }
    });
    ctx.closePath();
    bCtx.closePath();

    const landGrad = ctx.createLinearGradient(0, h * 0.2, 0, h * 0.75);
    landGrad.addColorStop(0, '#2B5B73');
    landGrad.addColorStop(0.5, '#3B7578');
    landGrad.addColorStop(1, '#264E60');
    ctx.fillStyle = landGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(72, 217, 255, 0.35)';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    bCtx.fillStyle = '#888888';
    bCtx.fill();
  });

  // Polar ice caps
  ctx.fillStyle = 'rgba(203, 224, 245, 0.52)';
  ctx.fillRect(0, 0, w, h * 0.06);
  ctx.fillRect(0, h * 0.94, w, h * 0.06);

  // Subtle orbital telemetry latitude/longitude graticule
  ctx.strokeStyle = 'rgba(72, 217, 255, 0.07)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 12; i++) {
    ctx.beginPath();
    ctx.moveTo((w / 12) * i, 0);
    ctx.lineTo((w / 12) * i, h);
    ctx.stroke();
  }
  for (let j = 1; j < 6; j++) {
    ctx.beginPath();
    ctx.moveTo(0, (h / 6) * j);
    ctx.lineTo(w, (h / 6) * j);
    ctx.stroke();
  }

  // Subtle coastal/city thermal clusters
  ctx.fillStyle = 'rgba(125, 228, 255, 0.45)';
  const hubs: Array<[number, number]> = [
    [0.69, 0.43], [0.71, 0.40], [0.68, 0.47], // Bengaluru, Delhi, Sriharikota corridor
    [0.52, 0.27], [0.55, 0.29], [0.83, 0.32], [0.24, 0.31], [0.27, 0.34],
  ];
  for (const [hx, hy] of hubs) {
    ctx.beginPath();
    ctx.arc(hx * w, hy * h, 2.4, 0, Math.PI * 2);
    ctx.fill();
  }

  // Cloud layer canvas
  const cloudCanvas = document.createElement('canvas');
  cloudCanvas.width = 512;
  cloudCanvas.height = 256;
  const cCtx = cloudCanvas.getContext('2d')!;
  cCtx.clearRect(0, 0, 512, 256);
  for (let i = 0; i < 65; i++) {
    const cx = ((i * 73) % 512);
    const cy = 28 + ((i * 41) % 200);
    const rx = 24 + (i % 5) * 14;
    const ry = 6 + (i % 3) * 5;
    const grad = cCtx.createRadialGradient(cx, cy, 2, cx, cy, rx);
    grad.addColorStop(0, 'rgba(226, 240, 255, 0.26)');
    grad.addColorStop(1, 'rgba(226, 240, 255, 0)');
    cCtx.fillStyle = grad;
    cCtx.beginPath();
    cCtx.ellipse(cx, cy, rx, ry, (i % 4) * 0.2, 0, Math.PI * 2);
    cCtx.fill();
  }

  const albedoMap = new THREE.CanvasTexture(albedoCanvas);
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.anisotropy = maxAnisotropy;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.anisotropy = maxAnisotropy;

  const cloudMap = new THREE.CanvasTexture(cloudCanvas);
  cloudMap.colorSpace = THREE.SRGBColorSpace;
  cloudMap.anisotropy = maxAnisotropy;

  return { albedoMap, bumpMap, cloudMap };
}

/**
 * Builds a composite 12-part procedural Bharatiya Antariksh Station (BAS) orbital spacecraft.
 */
function buildBasStationModel(): THREE.Group {
  const station = new THREE.Group();

  const hullMat = new THREE.MeshStandardMaterial({
    color: 0xdbe5f2,
    roughness: 0.34,
    metalness: 0.65,
  });
  const darkMetalMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.45,
    metalness: 0.85,
  });
  const solarMat = new THREE.MeshPhysicalMaterial({
    color: 0x0f2d5e,
    emissive: 0x092044,
    emissiveIntensity: 0.45,
    roughness: 0.14,
    metalness: 0.72,
    clearcoat: 0.8,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0x48d9ff,
    emissive: 0x48d9ff,
    emissiveIntensity: 0.9,
    roughness: 0.2,
    metalness: 0.3,
  });

  // 1. Core Habitat Cylinder
  const core = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.75, 20), hullMat);
  core.rotation.z = Math.PI / 2;
  station.add(core);

  // 2. Pressurized Research Module (CRM-01)
  const lab = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.48, 20), hullMat);
  lab.position.set(0.55, 0, 0);
  lab.rotation.z = Math.PI / 2;
  station.add(lab);

  // 3. Docking Node Sphere
  const node = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 16), darkMetalMat);
  node.position.set(-0.42, 0, 0);
  station.add(node);

  // 4. Cupola Observation Dome
  const cupola = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, 0.08, 12), accentMat);
  cupola.position.set(-0.42, -0.14, 0);
  station.add(cupola);

  // 5. Structural Integrated Truss Spine
  const truss = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 1.85), darkMetalMat);
  truss.position.set(0.05, 0.04, 0);
  station.add(truss);

  // 6-9. Four Articulated Photovoltaic Solar Wings
  const wingPositions: Array<[number, number]> = [
    [0.05, 0.65],
    [0.05, -0.65],
    [0.24, 0.65],
    [0.24, -0.65],
  ];
  const wingGeo = new THREE.BoxGeometry(0.14, 0.012, 0.56);
  wingPositions.forEach(([x, z]) => {
    const wing = new THREE.Mesh(wingGeo, solarMat);
    wing.position.set(x, 0.04, z);
    station.add(wing);
  });

  // 10-11. Dual Thermal Radiators
  const radGeo = new THREE.BoxGeometry(0.22, 0.01, 0.24);
  const radA = new THREE.Mesh(radGeo, hullMat);
  radA.position.set(-0.22, 0.16, 0.22);
  radA.rotation.x = 0.45;
  station.add(radA);

  const radB = new THREE.Mesh(radGeo, hullMat);
  radB.position.set(-0.22, 0.16, -0.22);
  radB.rotation.x = -0.45;
  station.add(radB);

  // 12. High-Gain S-Band Communication Dish
  const dish = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.045, 16, 1, true), darkMetalMat);
  dish.position.set(0.55, 0.15, 0);
  dish.rotation.x = Math.PI;
  station.add(dish);

  // Navigation Beacon Collar
  const beacon = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.008, 8, 24), accentMat);
  beacon.position.set(0.28, 0, 0);
  beacon.rotation.y = Math.PI / 2;
  station.add(beacon);

  return station;
}

export function OrbitalScene({
  scrollProgress = 0,
  variant = 'hero',
  className = '',
}: OrbitalSceneProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef(scrollProgress);
  const [webglFailed, setWebglFailed] = useState(false);

  scrollRef.current = scrollProgress;

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    // Detect software WebGL (SwiftShader / llvmpipe / WARP) from renderer string
    const isSoftwareGl = (() => {
      try {
        const probe = document.createElement('canvas');
        const gl = probe.getContext('webgl2') || probe.getContext('webgl');
        if (!gl) return true;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
        const gpu = String(gl.getParameter(param));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglFailed(true);
      return;
    }

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.38;
    renderer.shadowMap.enabled = false;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x050810, 0.015);

    // Studio PBR environment reflections
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 200);
    camera.position.set(0, 0.55, variant === 'compact' ? 5.4 : 6.1);

    // Warm solar key light positioned to illuminate the camera-facing hemisphere + cyan rim
    const sunLight = new THREE.DirectionalLight(0xfff6e5, 3.4);
    sunLight.position.set(6.5, 3.2, 7.5);
    scene.add(sunLight);

    const hemiLight = new THREE.HemisphereLight(0x7cc6ff, 0x0b1528, 1.05);
    scene.add(hemiLight);

    const rimLight = new THREE.DirectionalLight(0x48d9ff, 1.6);
    rimLight.position.set(-7, -1.5, -4);
    scene.add(rimLight);

    // Orbital Assembly Group
    const worldGroup = new THREE.Group();
    if (variant === 'hero') {
      worldGroup.position.set(1.65, -0.15, 0);
    }
    scene.add(worldGroup);

    // 1. Procedural Earth Sphere
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const { albedoMap, bumpMap, cloudMap } = createProceduralEarthTextures(maxAniso);

    const earthRadius = 2.15;
    const earthGeo = new THREE.SphereGeometry(earthRadius, 48, 36);
    const earthMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: albedoMap,
      bumpMap,
      bumpScale: 0.035,
      roughness: 0.68,
      metalness: 0.12,
    });
    const earthMesh = new THREE.Mesh(earthGeo, earthMat);
    earthMesh.rotation.z = THREE.MathUtils.degToRad(23.4);
    earthMesh.rotation.y = -2.2; // Center India / South Asia horizon
    worldGroup.add(earthMesh);

    // 2. Cloud Shell
    const cloudGeo = new THREE.SphereGeometry(earthRadius + 0.025, 40, 28);
    const cloudMat = new THREE.MeshStandardMaterial({
      map: cloudMap,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      roughness: 0.9,
    });
    const cloudMesh = new THREE.Mesh(cloudGeo, cloudMat);
    worldGroup.add(cloudMesh);

    // 3. Atmospheric Fresnel Glow Shell
    const atmoGeo = new THREE.SphereGeometry(earthRadius * 1.075, 40, 28);
    const atmoMat = new THREE.ShaderMaterial({
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mvPos.xyz;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          float fresnel = pow(1.0 - max(0.0, dot(normalize(vNormal), normalize(vViewPos))), 3.2);
          vec3 glow = mix(vec3(0.28, 0.48, 1.0), vec3(0.28, 0.85, 1.0), fresnel);
          gl_FragColor = vec4(glow, fresnel * 0.72);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
      depthWrite: false,
    });
    const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
    worldGroup.add(atmoMesh);

    // 4. BAS Orbital Path Ring (51.6 deg inclination)
    const orbitRadius = earthRadius + 0.68;
    const orbitCurvePoints: THREE.Vector3[] = [];
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      orbitCurvePoints.push(new THREE.Vector3(Math.cos(a) * orbitRadius, 0, Math.sin(a) * orbitRadius));
    }
    const orbitCurve = new THREE.CatmullRomCurve3(orbitCurvePoints, true);
    const orbitTubeGeo = new THREE.TubeGeometry(orbitCurve, 96, 0.006, 6, true);
    const orbitMat = new THREE.MeshBasicMaterial({
      color: 0x48d9ff,
      transparent: true,
      opacity: 0.42,
    });
    const orbitGroup = new THREE.Group();
    orbitGroup.rotation.x = THREE.MathUtils.degToRad(26);
    orbitGroup.rotation.z = THREE.MathUtils.degToRad(-18);
    orbitGroup.add(new THREE.Mesh(orbitTubeGeo, orbitMat));

    // Secondary outer telemetry reference ring
    const outerRingGeo = new THREE.RingGeometry(orbitRadius + 0.34, orbitRadius + 0.352, 96);
    const outerRingMat = new THREE.MeshBasicMaterial({
      color: 0x477bff,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
    });
    const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat);
    outerRing.rotation.x = Math.PI / 2;
    orbitGroup.add(outerRing);

    // 5. Bharatiya Antariksh Station (BAS) Composite Model orbiting on trajectory
    const basStation = buildBasStationModel();
    basStation.scale.setScalar(0.72);
    orbitGroup.add(basStation);
    worldGroup.add(orbitGroup);

    // 6. Deep-Space Starfield (Points)
    const starCount = 750;
    const starPositions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const r = 18 + (i % 25) * 1.4;
      const theta = ((i * 137.5) % 360) * (Math.PI / 180);
      const phi = Math.acos(2 * (((i * 31) % 100) / 100) - 1);
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
      starPositions[i * 3 + 2] = r * Math.cos(phi);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    const starMat = new THREE.PointsMaterial({
      color: 0xcbd5e1,
      size: 0.065,
      transparent: true,
      opacity: 0.72,
    });
    const stars = new THREE.Points(starGeo, starMat);
    scene.add(stars);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // Reusable scratch vectors (zero GC in render loop)
    const _lookTarget = new THREE.Vector3(0, 0, 0);
    let orbitAngle = 0.65;
    let lastTime = performance.now();
    let frameId = 0;
    let disposed = false;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function afterDraw(cb: () => void) {
      if (disposed) return;
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl.fenceSync === 'function') {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (status === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 8);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 95);
          }
        };
        frameId = window.setTimeout(poll, 8);
      } else {
        frameId = window.setTimeout(cb, 110);
      }
    }

    function tick() {
      if (disposed) return;
      const now = performance.now();
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      if (!prefersReducedMotion) {
        earthMesh.rotation.y += dt * 0.045;
        cloudMesh.rotation.y += dt * 0.06;
        stars.rotation.y += dt * 0.004;
        orbitAngle += dt * 0.22;
      }

      // Position BAS along orbital ring
      basStation.position.set(
        Math.cos(orbitAngle) * orbitRadius,
        0,
        Math.sin(orbitAngle) * orbitRadius
      );
      basStation.rotation.y = -orbitAngle + Math.PI / 2;

      // Smooth scroll-driven cinematic camera & world framing
      const sp = Math.max(0, Math.min(1, scrollRef.current));
      if (variant === 'hero') {
        const targetX = THREE.MathUtils.lerp(1.65, -0.35, sp);
        const targetY = THREE.MathUtils.lerp(-0.15, 0.2, sp);
        const targetCamZ = THREE.MathUtils.lerp(6.1, 5.0, sp);
        worldGroup.position.x = THREE.MathUtils.damp(worldGroup.position.x, targetX, 3.2, dt);
        worldGroup.position.y = THREE.MathUtils.damp(worldGroup.position.y, targetY, 3.2, dt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, targetCamZ, 3.2, dt);
      }

      _lookTarget.set(0, 0, 0);
      camera.lookAt(_lookTarget);
      renderer.render(scene, camera);

      if (prefersReducedMotion) {
        return;
      }
      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    tick();

    const handleResize = () => {
      if (!container || disposed) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', handleResize);
      earthGeo.dispose();
      earthMat.dispose();
      cloudGeo.dispose();
      cloudMat.dispose();
      atmoGeo.dispose();
      atmoMat.dispose();
      orbitTubeGeo.dispose();
      orbitMat.dispose();
      outerRingGeo.dispose();
      outerRingMat.dispose();
      starGeo.dispose();
      starMat.dispose();
      albedoMap.dispose();
      bumpMap.dispose();
      cloudMap.dispose();
      envTex.dispose();
      renderer.dispose();
    };
  }, [variant]);

  if (webglFailed) {
    return (
      <div
        className={`flex items-center justify-center bg-gradient-to-br from-[#050810] via-[#0B1528] to-[#050810] ${className}`}
        data-testid="orbital-fallback"
      >
        <div className="relative h-64 w-64 rounded-full border border-[#48D9FF]/30 bg-radial from-[#153A63] via-[#0A1A32] to-[#050810]">
          <div className="absolute -inset-6 rounded-full border border-dashed border-[#48D9FF]/25" />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={mountRef}
      data-testid="orbital-webgl-canvas"
      className={`pointer-events-none select-none ${className}`}
      aria-hidden="true"
    />
  );
}
