import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Activity, AlertTriangle, CheckCircle2, Cpu, Eye, Layers, Radio, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

gsap.registerPlugin(ScrollTrigger);

const HERO_NEBULA_IMG = '/src/assets/images/tara_hero_nebula_1795816719039.jpg';
const WATCH_STATION_IMG = '/src/assets/images/tara_watch_station_1795816719352.jpg';
const UNDERSTAND_EARTH_IMG = '/src/assets/images/tara_understand_earth_1795816721054.jpg';
const VERIFY_ORBITAL_IMG = '/src/assets/images/tara_verify_orbital_1795816720508.jpg';

const HOI_DEMO_STATES = [
  {
    key: 'approach',
    label: 'Workstation Approach',
    activity: 'Walking',
    confidence: 0.91,
    object: 'Workstation_Deck',
    hoiStatus: 'proximal_reach',
    distance: '0.42 m',
    explanation:
      'Body centroid advancing toward CRM-01 optical workstation; 12-frame temporal stability 94%.',
  },
  {
    key: 'grasp',
    label: 'Bottle Grasp',
    activity: 'Picking up an object',
    confidence: 0.94,
    object: 'Bottle_01',
    hoiStatus: 'verified · holding',
    distance: '0.03 m',
    explanation:
      'Right-hand index & thumb landmarks aligned with Bottle_01 centroid for 2.6s continuous dwell.',
  },
  {
    key: 'manipulate',
    label: 'Assay Manipulation',
    activity: 'Manipulating equipment',
    confidence: 0.92,
    object: 'Bottle_01',
    hoiStatus: 'verified · manipulating',
    distance: '0.02 m',
    explanation:
      'Bimanual wrist kinematics indicate controlled 45° container inversion over magnetic retention dock.',
  },
  {
    key: 'console',
    label: 'Control Panel Confirm',
    activity: 'Interacting with a control panel',
    confidence: 0.89,
    object: 'Status_Console',
    hoiStatus: 'verified · operating_panel',
    distance: '0.04 m',
    explanation:
      'Hand contact registered on Status_Console telemetry interface; ready for step confirmation.',
  },
];

const VERIFY_STEPS_PREVIEW = [
  {
    step: '01',
    title: 'Approach Workstation',
    status: 'Confirmed',
    tone: 'text-emerald-400',
    note: 'Walking sustained 2.4s · 91% confidence',
  },
  {
    step: '02',
    title: 'Pick Up Bottle_01',
    status: 'Confirmed',
    tone: 'text-emerald-400',
    note: 'Holding HOI verified on Bottle_01 · 2.8s dwell',
  },
  {
    step: '03',
    title: 'Manipulate Fluid Container',
    status: 'In Progress',
    tone: 'text-[#F37321]',
    note: 'Awaiting temporal hold (2.1s / 3.0s)',
  },
  {
    step: '04',
    title: 'Place Bottle on Retention Dock',
    status: 'Pending',
    tone: 'text-zinc-500',
    note: 'Awaiting completion of Step 03',
  },
];

function ChamferButton({
  label,
  onClick,
  accent = false,
}: {
  label: string;
  onClick: () => void;
  accent?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`spacehub-btn-frame ${accent ? 'spacehub-btn-frame-accent' : ''}`}
    >
      <span className="spacehub-btn-inner">
        <span>{label}</span>
        <span aria-hidden="true" className="text-[10px] leading-none opacity-85">
          ▸
        </span>
      </span>
    </button>
  );
}

export function LandingPage() {
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [selectedHoiIdx, setSelectedHoiIdx] = useState(1);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 48);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let ctx: gsap.Context | null = null;
    if (!prefersReduced && containerRef.current) {
      ctx = gsap.context(() => {
        gsap.utils.toArray<HTMLElement>('.sh-reveal').forEach((elem) => {
          gsap.fromTo(
            elem,
            { y: 26, opacity: 0 },
            {
              y: 0,
              opacity: 1,
              duration: 0.85,
              ease: 'power3.out',
              scrollTrigger: {
                trigger: elem,
                start: 'top 84%',
                once: true,
              },
            }
          );
        });
      }, containerRef);
    }

    return () => {
      window.removeEventListener('scroll', onScroll);
      ctx?.revert();
    };
  }, []);

  const currentHoi = HOI_DEMO_STATES[selectedHoiIdx];

  return (
    <div ref={containerRef} className="relative min-h-screen bg-[#000000] text-white">
      {/* Top Bar — Floating Hanwha Space Hub 3-Zone Header */}
      <header
        className={`fixed top-0 left-0 right-0 z-50 transition-colors duration-300 ${
          scrolled ? 'bg-black/82 backdrop-blur-md border-b border-white/10' : 'bg-transparent'
        }`}
      >
        <div className="mx-auto flex h-20 max-w-[1440px] items-center justify-between gap-6 px-6 lg:px-12">
          <Link
            to="/"
            className="font-wordmark shrink-0 text-[18px] tracking-[0.14em] text-white whitespace-nowrap transition-opacity hover:opacity-85"
          >
            TARA
          </Link>

          <nav aria-label="Primary landing navigation" className="hidden items-center gap-9 md:flex">
            <a
              href="#watch"
              className="text-[13px] font-medium tracking-[0.04em] text-white/85 transition-colors hover:text-[#F37321] whitespace-nowrap shrink-0"
            >
              Watch
            </a>
            <a
              href="#understand"
              className="text-[13px] font-medium tracking-[0.04em] text-white/85 transition-colors hover:text-[#F37321] whitespace-nowrap shrink-0"
            >
              Understand
            </a>
            <a
              href="#verify"
              className="text-[13px] font-medium tracking-[0.04em] text-white/85 transition-colors hover:text-[#F37321] whitespace-nowrap shrink-0"
            >
              Verify
            </a>
            <a
              href="#alert"
              className="text-[13px] font-medium tracking-[0.04em] text-white/85 transition-colors hover:text-[#F37321] whitespace-nowrap shrink-0"
            >
              Alert
            </a>
            <a
              href="#architecture"
              className="text-[13px] font-medium tracking-[0.04em] text-white/85 transition-colors hover:text-[#F37321] whitespace-nowrap shrink-0"
            >
              Architecture
            </a>
          </nav>

          <div className="flex shrink-0 items-center">
            <button
              type="button"
              onClick={() => navigate('/auth')}
              className="text-[13px] font-medium tracking-[0.06em] text-white transition-colors hover:text-[#F37321] whitespace-nowrap shrink-0 cursor-pointer"
            >
              Mission Control
            </button>
          </div>
        </div>
      </header>

      <main>
        {/* CHAPTER 1: HERO — Full-Viewport Deep Space Nebula + Orange Optical Viewfinder */}
        <section className="relative flex min-h-screen w-full items-center overflow-hidden bg-[#000000]">
          {/* Full-Bleed Cosmic Nebula Photograph */}
          <div className="absolute inset-0 z-0">
            <img
              src={HERO_NEBULA_IMG}
              alt="Deep space crimson and amber nebula starfield"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover object-center opacity-92"
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'linear-gradient(90deg, rgba(0,0,0,0.78) 0%, rgba(0,0,0,0.34) 44%, rgba(0,0,0,0.22) 100%), linear-gradient(180deg, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0) 24%, rgba(0,0,0,0) 76%, rgba(0,0,0,0.96) 100%)',
              }}
            />
          </div>

          {/* Signature Optical Viewfinder Frame — Outer Orange Corner Brackets */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-6 top-20 bottom-20 z-10 lg:inset-x-10 lg:top-22 lg:bottom-20"
          >
            {/* Outer Top-Left */}
            <div className="absolute top-0 left-0 h-16 w-16 border-t border-l border-[#F37321]/55 lg:h-28 lg:w-28" />
            {/* Outer Top-Right */}
            <div className="absolute top-0 right-0 h-16 w-16 border-t border-r border-[#F37321]/55 lg:h-28 lg:w-28" />
            {/* Outer Bottom-Left */}
            <div className="absolute bottom-0 left-0 h-16 w-16 border-b border-l border-[#F37321]/55 lg:h-28 lg:w-28" />
            {/* Outer Bottom-Right */}
            <div className="absolute right-0 bottom-0 h-16 w-16 border-r border-b border-[#F37321]/55 lg:h-28 lg:w-28" />

            {/* Inner Centered Optical Targeting Frame */}
            <div className="absolute top-1/2 left-1/2 hidden h-[36vh] max-h-[320px] w-[34vw] max-w-[490px] -translate-x-1/2 -translate-y-1/2 md:block">
              <div className="absolute top-0 left-0 h-5 w-5 border-t border-l border-[#F37321]/85" />
              <div className="absolute top-0 right-0 h-5 w-5 border-t border-r border-[#F37321]/85" />
              <div className="absolute bottom-0 left-0 h-5 w-5 border-b border-l border-[#F37321]/85" />
              <div className="absolute right-0 bottom-0 h-5 w-5 border-r border-b border-[#F37321]/85" />
              {/* Center Precision Reticle Crosshair (+) */}
              <div className="absolute top-1/2 left-1/2 h-11 w-px -translate-x-1/2 -translate-y-1/2 bg-[#F37321]/85" />
              <div className="absolute top-1/2 left-1/2 h-px w-11 -translate-x-1/2 -translate-y-1/2 bg-[#F37321]/85" />
            </div>
          </div>

          {/* Hero Left-Aligned Refined Typography */}
          <div className="relative z-20 mx-auto w-full max-w-[1440px] px-8 pt-12 pb-28 lg:px-16">
            <div className="max-w-[600px]">
              <h1 className="text-4xl font-light leading-[1.16] tracking-[-0.015em] text-white sm:text-5xl lg:text-[54px]">
                For Earth, For Orbit, For Crew
              </h1>
              <p className="mt-5 max-w-[460px] text-sm font-light leading-[1.75] text-white/85 sm:text-[15px]">
                TARA is the Task-Aware Astronaut Recognition Assistant uniting real-time computer
                vision, human-object interaction intelligence, and procedural verification for the
                Bharatiya Antariksh Station.
              </p>
              <div className="mt-9">
                <ChamferButton
                  label="Enter Mission Control"
                  onClick={() => navigate('/auth')}
                />
              </div>
            </div>
          </div>

          {/* Bottom-Left Program Mark (Hanwha emblem anchor position) */}
          <div className="pointer-events-none absolute bottom-7 left-8 z-20 flex items-center gap-2.5 lg:left-12">
            <svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true">
              <circle cx="14" cy="14" r="9.5" stroke="#FFFFFF" strokeWidth="1.2" strokeOpacity="0.85" />
              <ellipse
                cx="14"
                cy="14"
                rx="12.5"
                ry="4.8"
                transform="rotate(-26 14 14)"
                stroke="#F37321"
                strokeWidth="1.2"
              />
              <circle cx="14" cy="14" r="2" fill="#FFFFFF" />
            </svg>
            <span className="text-xs font-medium tracking-[0.14em] text-white/90 uppercase">
              BAS Orbital AI
            </span>
          </div>

          {/* Bottom-Center Scroll Prompt */}
          <a
            href="#watch"
            className="absolute bottom-7 left-1/2 z-20 -translate-x-1/2 text-[11px] font-medium tracking-[0.24em] text-white/80 uppercase transition-colors hover:text-[#F37321] whitespace-nowrap"
          >
            SCROLL TO EXPLORE
          </a>

          {/* Bottom-Right Framed Live Preview Card (Hanwha Space Hub lower-right media card anchor) */}
          <button
            type="button"
            onClick={() => navigate('/auth')}
            className="group absolute right-10 bottom-20 z-20 hidden w-[290px] overflow-hidden border border-[#F37321]/60 bg-black/82 text-left transition-colors hover:border-[#F37321] lg:block cursor-pointer"
          >
            <div className="relative aspect-[16/9] w-full overflow-hidden bg-[#06070A]">
              <svg
                viewBox="0 0 320 180"
                className="h-full w-full"
                role="img"
                aria-label="Live optical bay computer vision preview"
              >
                <rect width="320" height="180" fill="#06070A" />
                <line x1="0" y1="128" x2="320" y2="128" stroke="#1E2129" strokeWidth="1" />
                <rect x="182" y="106" width="104" height="30" fill="#101218" stroke="#2D313D" />
                <path
                  d="M78 40 V28 H90 M148 28 H160 V40 M160 138 V150 H148 M90 150 H78 V138"
                  fill="none"
                  stroke="#F37321"
                  strokeWidth="1.5"
                />
                <g stroke="#FFFFFF" strokeOpacity="0.88" strokeWidth="1.6" strokeLinecap="round">
                  <line x1="119" y1="48" x2="119" y2="66" />
                  <line x1="101" y1="66" x2="137" y2="66" />
                  <line x1="137" y1="66" x2="164" y2="82" />
                  <line x1="164" y1="82" x2="198" y2="92" />
                  <line x1="101" y1="66" x2="94" y2="94" />
                  <line x1="119" y1="66" x2="119" y2="104" />
                  <line x1="109" y1="104" x2="129" y2="104" />
                  <line x1="109" y1="104" x2="105" y2="140" />
                  <line x1="129" y1="104" x2="133" y2="140" />
                </g>
                <rect x="193" y="76" width="28" height="34" fill="none" stroke="#F37321" strokeWidth="1.2" />
                <line x1="198" y1="92" x2="207" y2="93" stroke="#22C55E" strokeWidth="1.5" strokeDasharray="3 2" />
                <text x="12" y="20" fill="#F37321" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">
                  CRM-01 OPTICAL BAY · LIVE CV
                </text>
                <text x="12" y="168" fill="#A1A1AA" fontSize="8" fontFamily="IBM Plex Mono, monospace">
                  AST-01 · HOI VERIFIED · 94%
                </text>
              </svg>
              <div className="absolute right-2.5 bottom-2.5 flex items-center gap-1.5 bg-black/80 px-2 py-1 font-mono text-[10px] tracking-[0.12em] text-white uppercase group-hover:text-[#F37321]">
                <span>Open Console</span>
                <span aria-hidden="true">▸</span>
              </div>
            </div>
          </button>
        </section>

        {/* CHAPTER 2: WATCH — Full-Bleed Orbital Station Cupola (Hanwha Launch Chapter Rhythm) */}
        <section
          id="watch"
          className="relative flex min-h-screen w-full items-center overflow-hidden bg-[#000000]"
        >
          <div className="absolute inset-0 z-0">
            <img
              src={WATCH_STATION_IMG}
              alt="Orbital space station research cupola module in low Earth orbit"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover object-center"
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'linear-gradient(90deg, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0.68) 38%, rgba(0,0,0,0.12) 72%, rgba(0,0,0,0.22) 100%), linear-gradient(180deg, #000000 0%, rgba(0,0,0,0) 18%, rgba(0,0,0,0) 82%, #000000 100%)',
              }}
            />
          </div>

          <div className="sh-reveal relative z-10 mx-auto w-full max-w-[1440px] px-8 py-28 lg:px-16">
            <div className="max-w-[540px]">
              <p className="font-mono text-[11px] tracking-[0.24em] text-[#F37321] uppercase">
                01 · Watch
              </p>
              <h2 className="mt-5 text-3xl font-light leading-[1.34] tracking-[-0.015em] text-white sm:text-4xl lg:text-[42px]">
                Continuous onboard optical awareness across every station research bay.
              </h2>
              <p className="mt-6 text-sm font-light leading-[1.8] text-zinc-300 sm:text-[15px]">
                Monitor astronaut operations over live webcam, RTSP, WebRTC, and archived mission
                footage with persistent multi-person tracking, 17 pose keypoints, 42 hand landmarks,
                and 8 toggleable HUD channels.
              </p>
              <div className="mt-10">
                <ChamferButton
                  label="Explore Live Monitoring"
                  onClick={() => navigate('/auth')}
                />
              </div>

              <div className="mt-14 grid max-w-md grid-cols-3 gap-6 border-t border-white/15 pt-6 font-mono tabular-nums">
                <div>
                  <div className="text-xl font-normal text-white">12</div>
                  <div className="mt-1 text-[11px] text-zinc-400">Activity Classes</div>
                </div>
                <div>
                  <div className="text-xl font-normal text-white">17 + 42</div>
                  <div className="mt-1 text-[11px] text-zinc-400">Pose &amp; Hand Nodes</div>
                </div>
                <div>
                  <div className="text-xl font-normal text-[#F37321]">&lt;45 ms</div>
                  <div className="mt-1 text-[11px] text-zinc-400">Inference Target</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* CHAPTER 3: UNDERSTAND — Photorealistic Earth Horizon Rising from Pure Black Starfield */}
        <section
          id="understand"
          className="relative flex min-h-screen w-full flex-col justify-between overflow-hidden bg-[#000000] py-28"
        >
          <div className="absolute inset-0 z-0">
            <img
              src={UNDERSTAND_EARTH_IMG}
              alt="Illuminated planet Earth horizon seen from Bharatiya Antariksh Station orbit"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover object-bottom"
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'linear-gradient(180deg, #000000 0%, rgba(0,0,0,0.74) 32%, rgba(0,0,0,0.18) 64%, rgba(0,0,0,0.88) 100%)',
              }}
            />
          </div>

          <div className="sh-reveal relative z-10 mx-auto w-full max-w-[1440px] px-8 lg:px-16">
            <div className="max-w-3xl">
              <p className="font-mono text-[11px] tracking-[0.24em] text-[#F37321] uppercase">
                02 · Understand
              </p>
              <h2 className="mt-5 text-3xl font-light leading-[1.32] tracking-[-0.015em] text-white sm:text-4xl lg:text-[42px]">
                Temporal activity smoothing and verified human-object interaction intelligence.
              </h2>
              <p className="mt-5 max-w-xl text-sm font-light leading-[1.8] text-zinc-300 sm:text-[15px]">
                Single-frame classification fails in microgravity. TARA fuses wrist kinematics,
                object proximity, and multi-frame temporal sliding windows to separate incidental
                reach from verified scientific manipulation.
              </p>
            </div>

            {/* Interactive HOI State Selector floating cleanly in upper starfield above Earth */}
            <div className="mt-10 max-w-5xl border border-white/15 bg-black/72 backdrop-blur-md">
              <div
                className="grid grid-cols-2 border-b border-white/12 sm:grid-cols-4"
                role="tablist"
                aria-label="Human-object interaction state demonstration"
              >
                {HOI_DEMO_STATES.map((item, idx) => {
                  const active = idx === selectedHoiIdx;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setSelectedHoiIdx(idx)}
                      className={`px-5 py-4 text-left transition-colors cursor-pointer border-r border-white/10 last:border-r-0 ${
                        active
                          ? 'bg-white/[0.06] text-white border-b-2 border-b-[#F37321]'
                          : 'text-zinc-400 hover:bg-white/[0.03] hover:text-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium">{item.label}</span>
                        <span
                          className={`font-mono text-[11px] tabular-nums ${
                            active ? 'text-[#F37321]' : 'text-zinc-500'
                          }`}
                        >
                          {Math.round(item.confidence * 100)}%
                        </span>
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-zinc-500">
                        {item.activity}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="grid gap-6 p-6 md:grid-cols-12 md:items-center">
                <div className="md:col-span-7">
                  <div className="font-mono text-[10px] tracking-[0.18em] text-zinc-400 uppercase">
                    Recognized Temporal Activity
                  </div>
                  <div className="mt-1.5 text-2xl font-light text-white">{currentHoi.activity}</div>
                  <p className="mt-2 text-xs leading-relaxed text-zinc-300">
                    {currentHoi.explanation}
                  </p>
                </div>
                <div className="grid grid-cols-3 gap-4 border-t border-white/10 pt-4 font-mono md:col-span-5 md:border-t-0 md:border-l md:pt-0 md:pl-6">
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Equipment</div>
                    <div className="mt-1 text-xs text-white">{currentHoi.object}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">HOI State</div>
                    <div className="mt-1 text-xs text-emerald-400">{currentHoi.hoiStatus}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500 uppercase">Distance</div>
                    <div className="mt-1 text-xs text-white tabular-nums">{currentHoi.distance}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="relative z-10 mx-auto w-full max-w-[1440px] px-8 pt-24 lg:px-16">
            <div className="flex flex-wrap items-center justify-between gap-4 font-mono text-[11px] tracking-[0.18em] text-white/60 uppercase">
              <span>LEO 408 KM · INCLINATION 51.6°</span>
              <span>BHARATIYA ANTARIKSH STATION · CORE RESEARCH MODULE</span>
            </div>
          </div>
        </section>

        {/* CHAPTER 4: VERIFY — Orbital Optical Console + Right-Aligned Editorial (Hanwha Mid-3 Rhythm) */}
        <section
          id="verify"
          className="relative flex min-h-screen w-full items-center overflow-hidden bg-[#000000]"
        >
          <div className="absolute inset-0 z-0">
            <img
              src={VERIFY_ORBITAL_IMG}
              alt="Precision orbital optical sensor console inside dark laboratory rack"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover object-left"
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'linear-gradient(90deg, rgba(0,0,0,0.12) 0%, rgba(0,0,0,0.45) 42%, rgba(0,0,0,0.92) 66%, #000000 100%), linear-gradient(180deg, #000000 0%, rgba(0,0,0,0) 16%, rgba(0,0,0,0) 84%, #000000 100%)',
              }}
            />
          </div>

          <div className="sh-reveal relative z-10 mx-auto w-full max-w-[1440px] px-8 py-28 lg:px-16">
            <div className="ml-auto max-w-[560px]">
              <p className="font-mono text-[11px] tracking-[0.24em] text-[#F37321] uppercase">
                03 · Verify
              </p>
              <h2 className="mt-5 text-3xl font-light leading-[1.34] tracking-[-0.015em] text-white sm:text-4xl lg:text-[42px]">
                Explainable rule engines verify every procedure step and sequence.
              </h2>
              <p className="mt-5 text-sm font-light leading-[1.8] text-zinc-300 sm:text-[15px]">
                Every experiment step evaluates sequential order, required equipment contact,
                temporal hold duration, confidence thresholds, and operator sign-off — generating a
                transparent audit explanation for every decision.
              </p>

              {/* Hairline Verification Readout */}
              <div className="mt-8 border-t border-white/15 bg-black/65 backdrop-blur-sm">
                <div className="flex items-center justify-between border-b border-white/12 py-3 font-mono text-[11px]">
                  <span className="text-zinc-300">EXP-BAS-01 · BOTTLE HANDLING PROTOCOL</span>
                  <span className="text-[#F37321] tabular-nums">60% VERIFIED</span>
                </div>
                <div className="divide-y divide-white/10">
                  {VERIFY_STEPS_PREVIEW.map((row) => (
                    <div key={row.step} className="flex items-start justify-between gap-4 py-3.5">
                      <div>
                        <div className="flex items-center gap-3">
                          <span className="font-mono text-[11px] text-zinc-500">{row.step}</span>
                          <span className="text-sm font-normal text-white">{row.title}</span>
                        </div>
                        <p className="mt-1 pl-7 font-mono text-[11px] text-zinc-400">{row.note}</p>
                      </div>
                      <span className={`shrink-0 font-mono text-[11px] uppercase ${row.tone}`}>
                        {row.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-9">
                <ChamferButton
                  label="Open Verification Console"
                  onClick={() => navigate('/auth')}
                />
              </div>
            </div>
          </div>
        </section>

        {/* CHAPTER 5: ALERT & SYSTEM ARCHITECTURE — Pure Black Editorial Index */}
        <section id="alert" className="border-t border-white/10 bg-[#000000] py-28">
          <div className="sh-reveal mx-auto max-w-[1440px] px-8 lg:px-16">
            <div className="grid gap-12 lg:grid-cols-12">
              <div className="lg:col-span-4">
                <p className="font-mono text-[11px] tracking-[0.24em] text-[#F37321] uppercase">
                  04 · Alert
                </p>
                <h2 className="mt-4 text-3xl font-light leading-[1.3] text-white sm:text-4xl">
                  Real-time deviation detection and mission escalation.
                </h2>
                <p className="mt-5 text-sm font-light leading-[1.8] text-zinc-400">
                  Sequence skips, hardware mismatches, step timeouts, and camera drops dispatch
                  structured incidents over Socket.IO, desktop alerts, and voice readout with
                  configurable cooldown deduplication.
                </p>
              </div>

              <div className="grid gap-px bg-white/10 sm:grid-cols-2 lg:col-span-8">
                {[
                  {
                    icon: AlertTriangle,
                    title: 'Sequence & Equipment Deviations',
                    desc: 'Detects out-of-order execution and unscheduled contact with sensitive scientific payloads.',
                    meta: 'Severity: High · Cooldown gated',
                  },
                  {
                    icon: Radio,
                    title: 'Socket.IO & Voice Escalation',
                    desc: 'Sub-150ms telemetry broadcast to Mission Control with optional browser notifications and TTS.',
                    meta: 'Event transport · Real-time',
                  },
                  {
                    icon: CheckCircle2,
                    title: 'Investigation Audit Trail',
                    desc: 'Acknowledge incidents, log root-cause notes, resolve, and jump straight to video timestamps.',
                    meta: 'Server-enforced RBAC',
                  },
                  {
                    icon: ShieldCheck,
                    title: 'Deduplication & Step Recovery',
                    desc: 'Suppresses continuous alarm storms and provides guided procedural step retry recovery.',
                    meta: 'Configurable 2s–300s cooldown',
                  },
                ].map((card) => (
                  <div key={card.title} className="bg-[#000000] p-7">
                    <card.icon className="h-5 w-5 text-[#F37321]" aria-hidden="true" />
                    <h3 className="mt-5 text-base font-medium text-white">{card.title}</h3>
                    <p className="mt-2.5 text-sm font-light leading-relaxed text-zinc-400">
                      {card.desc}
                    </p>
                    <div className="mt-5 font-mono text-[11px] text-zinc-500">{card.meta}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section id="architecture" className="border-t border-white/10 bg-[#050507] py-28">
          <div className="sh-reveal mx-auto max-w-[1440px] px-8 lg:px-16">
            <div className="max-w-2xl">
              <p className="font-mono text-[11px] tracking-[0.24em] text-[#F37321] uppercase">
                05 · System Architecture
              </p>
              <h2 className="mt-4 text-3xl font-light leading-[1.3] text-white sm:text-4xl">
                Decoupled MERN Mission Backend &amp; FastAPI Vision Microservice.
              </h2>
            </div>

            <div className="mt-14 grid gap-px bg-white/10 md:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  icon: Eye,
                  stage: 'Stage 01',
                  title: 'Optical Acquisition',
                  items: [
                    'Onboard Webcams & RTSP',
                    'WebRTC Low-Latency Transport',
                    'Uploaded Mission Footage',
                    'Explicitly Tagged Demo Feed',
                  ],
                },
                {
                  icon: Cpu,
                  stage: 'Stage 02',
                  title: 'Python FastAPI Engine',
                  items: [
                    'YOLOv8 Person & Object Tracking',
                    'MediaPipe Pose & Hand Landmarks',
                    'PyTorch Temporal HAR Classifier',
                    'Pluggable Model Registry',
                  ],
                },
                {
                  icon: Layers,
                  stage: 'Stage 03',
                  title: 'Node.js & MongoDB Core',
                  items: [
                    'JWT Auth & Server-Side RBAC',
                    'Rule-Based Verification Engine',
                    'Socket.IO Real-Time Telemetry',
                    'Alert Deduplication & Audit Log',
                  ],
                },
                {
                  icon: Activity,
                  stage: 'Stage 04',
                  title: 'Mission Control Suite',
                  items: [
                    '8-Channel Live CV Overlays',
                    'Procedure Authoring & Sign-Off',
                    'Timestamped Evidence Replay',
                    'Dataset Readiness & CSV/PDF',
                  ],
                },
              ].map((tier) => (
                <div key={tier.stage} className="bg-[#050507] p-7">
                  <div className="flex items-center justify-between">
                    <tier.icon className="h-5 w-5 text-[#F37321]" aria-hidden="true" />
                    <span className="font-mono text-[11px] text-zinc-500 uppercase">{tier.stage}</span>
                  </div>
                  <h3 className="mt-5 text-lg font-normal text-white">{tier.title}</h3>
                  <ul className="mt-5 space-y-2.5 border-t border-white/10 pt-5 text-xs font-light text-zinc-400">
                    {tier.items.map((item) => (
                      <li key={item} className="flex items-center gap-2.5">
                        <span className="h-1 w-1 bg-[#F37321]" aria-hidden="true" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* CLOSING VIEWFINDER CTA */}
        <section className="relative border-t border-white/10 bg-[#000000] py-28">
          <div className="mx-auto max-w-[1440px] px-8 lg:px-16">
            <div className="relative border border-white/12 bg-[#07080B] px-8 py-14 sm:px-14">
              {/* Viewfinder corner ticks */}
              <div className="pointer-events-none absolute top-0 left-0 h-5 w-5 border-t border-l border-[#F37321]" />
              <div className="pointer-events-none absolute top-0 right-0 h-5 w-5 border-t border-r border-[#F37321]" />
              <div className="pointer-events-none absolute bottom-0 left-0 h-5 w-5 border-b border-l border-[#F37321]" />
              <div className="pointer-events-none absolute right-0 bottom-0 h-5 w-5 border-r border-b border-[#F37321]" />

              <div className="flex flex-col items-start justify-between gap-8 lg:flex-row lg:items-center">
                <div>
                  <p className="font-mono text-[11px] tracking-[0.22em] text-[#F37321] uppercase">
                    Bharatiya Antariksh Station Operations
                  </p>
                  <h2 className="mt-3 text-3xl font-light text-white sm:text-4xl">
                    Enter the TARA Mission Control Console
                  </h2>
                  <p className="mt-3 max-w-xl text-sm font-light text-zinc-400">
                    Sign in as an operator, researcher, or flight administrator to monitor live
                    optical bays, verify experiment workflows, and inspect mission analytics.
                  </p>
                </div>
                <ChamferButton
                  label="Enter Mission Control"
                  accent
                  onClick={() => navigate('/auth')}
                />
              </div>
            </div>
          </div>
        </section>

        {/* Quiet Space Hub Footer */}
        <footer className="border-t border-white/10 bg-[#000000] py-10">
          <div className="mx-auto flex max-w-[1440px] flex-col items-start justify-between gap-4 px-8 text-xs text-zinc-500 sm:flex-row sm:items-center lg:px-16">
            <div className="flex items-center gap-4">
              <span className="font-wordmark text-sm tracking-[0.14em] text-white">TARA</span>
              <span aria-hidden="true" className="text-zinc-700">|</span>
              <span>Task-Aware Astronaut Recognition Assistant · Bharatiya Antariksh Station</span>
            </div>
            <div className="flex items-center gap-7">
              <a href="#watch" className="transition-colors hover:text-white">
                Watch
              </a>
              <a href="#understand" className="transition-colors hover:text-white">
                Understand
              </a>
              <a href="#verify" className="transition-colors hover:text-white">
                Verify
              </a>
              <a href="#architecture" className="transition-colors hover:text-white">
                Architecture
              </a>
              <Link to="/auth" className="text-[#F37321] transition-opacity hover:opacity-80">
                Mission Control
              </Link>
            </div>
          </div>
        </footer>
      </main>
    </div>
  );
}
