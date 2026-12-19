<script lang="ts">
  import ScoreCard from './ScoreCard.svelte';
  import MapPane from './MapPane.svelte';
  import SvgMap from './SvgMap.svelte';
  import ScoringRubric from './ScoringRubric.svelte';
  import L from 'leaflet';
  import { avgScore, seatVotesCurve, partisanBias } from '../utils/compactnessMetrics';
  import { computeThresholds } from '../utils/spatialAnalysis';
  import type { DistrictThresholds, ColorByMode } from '../types';
  import type { DistrictCompactness, SeatVotePoint } from '../utils/compactnessMetrics';
  import type { DistrictMetrics, DistrictDelta, FairnessMetrics } from '../types';
  import type { DisplacementMetrics, DistrictDisplacement } from '../types/cdm';
  import { fmtPop } from '../utils/displacementMetrics';

  interface CatalogEntry {
    filename: string;
    label: string;
    chamber: string;
    year: number;
    provenance: string;
    tags: string[];
    description?: string;
  }

  interface LoadedPlan {
    entry: CatalogEntry;
    geojson: GeoJSON.FeatureCollection;
    metrics: Map<string, DistrictMetrics>;
  }

  interface Props {
    planA: LoadedPlan;
    planB: LoadedPlan;
    compactnessA: Map<string, DistrictCompactness>;
    compactnessB: Map<string, DistrictCompactness>;
    countySplitsA: number | null;
    countySplitsB: number | null;
    deltas: DistrictDelta[];
    fairnessA: FairnessMetrics;
    fairnessB: FairnessMetrics;
    displacement?: DisplacementMetrics | null;
    displacementDistricts?: DistrictDisplacement[];
    colorBy: 'partisan' | 'minority_vap' | 'pop';
    onMapReadyA?: (map: L.Map) => void;
    onMapReadyB?: (map: L.Map) => void;
    onColorByChange?: (v: 'partisan' | 'minority_vap' | 'pop') => void;
  }

  let {
    planA, planB, compactnessA, compactnessB,
    countySplitsA, countySplitsB,
    deltas, fairnessA, fairnessB,
    displacement, displacementDistricts = [],
    colorBy, onMapReadyA, onMapReadyB, onColorByChange
  }: Props = $props();

  // Local color override for delta-based map layers (not propagated to CompareView)
  let deltaColorBy = $state<'flip' | 'competitive_change' | 'minority_change' | null>(null);
  const effectiveColorBy = $derived<ColorByMode>(deltaColorBy ?? colorBy);

  // Delta lookup maps — Plan A by districtId, Plan B by matchedBId
  const deltaMapA = $derived(new Map(deltas.map(d => [d.districtId, d])));
  const deltaMapB = $derived(new Map(deltas.map(d => [d.matchedBId, d])));

  // ── Rollup counts ────────────────────────────────────────────────────────

  const nFlips        = $derived(deltas.filter(d => d.partisanFlipLabel !== '').length);
  const nCompChange   = $derived(deltas.filter(d => d.competitiveChangeLabel !== '').length);
  const nVraChange    = $derived(deltas.filter(d => d.bvapChangeLabel !== '' || d.mvapChangeLabel !== '').length);
  
  // District is "changed" if:
  // 1. Significant metric change (>5 points partisan lean or minority VAP%), OR
  // 2. Boundary change (>5% of population displaced from original district)
  const nSigChange    = $derived(deltas.filter(d => {
    const metricChange = Math.abs(d.deltaPartisanLean) > 5 || Math.abs(d.deltaMinorityVapPct) > 5;
    const boundaryChange = displacementDistricts.some(
      dd => dd.districtIdA === d.districtId && dd.displacedPct > 0.05
    );
    return metricChange || boundaryChange;
  }).length);

  // ── Derived summary stats ────────────────────────────────────────────────

  function planStats(p: LoadedPlan) {
    const ms = [...p.metrics.values()];
    const n = ms.length;
    if (n === 0) return { n, total: 0, ideal: 0, maxDev: 0, mmDistricts: 0, bvapMaj: 0, demSeats: 0, repSeats: 0 };
    const pops = ms.map(m => m.totalPop);
    const total = pops.reduce((s, v) => s + v, 0);
    const ideal = total / n;
    const maxDev = Math.max(...pops.map(p => ideal > 0 ? Math.abs(p - ideal) / ideal : 0)) * 100;
    const mmDistricts = ms.filter(m => m.minorityVapPct > 50).length;
    const bvapMaj = ms.filter(m => m.vap > 0 && (m.blackVap / m.vap) * 100 > 50).length;
    const demSeats = ms.filter(m => m.partisanLean > 50).length;
    return { n, total, ideal, maxDev, mmDistricts, bvapMaj, demSeats, repSeats: n - demSeats };
  }

  const sA = $derived(planStats(planA));
  const sB = $derived(planStats(planB));

  function rubricSummary(p: LoadedPlan, s: ReturnType<typeof planStats>, thresh: DistrictThresholds) {
    return {
      name: p.entry.label,
      year: p.entry.year,
      n: s.n,
      maxDev: s.maxDev,
      demSeats: s.demSeats,
      repSeats: s.repSeats,
      bvapMaj: s.bvapMaj,
      mmDistricts: s.mmDistricts,
      competitive: thresh.competitive,
    };
  }
  const threshA = $derived(computeThresholds([...planA.metrics.values()]));
  const threshB = $derived(computeThresholds([...planB.metrics.values()]));
  const avgPPA = $derived(avgScore(compactnessA, 'polsbyPopper'));
  const avgPPB = $derived(avgScore(compactnessB, 'polsbyPopper'));
  const avgCHRA = $derived(avgScore(compactnessA, 'convexHullRatio'));
  const avgCHRB = $derived(avgScore(compactnessB, 'convexHullRatio'));
  const biasA = $derived(partisanBias([...planA.metrics.values()]));
  const biasB = $derived(partisanBias([...planB.metrics.values()]));
  const svCurveA = $derived(seatVotesCurve([...planA.metrics.values()]));
  const svCurveB = $derived(seatVotesCurve([...planB.metrics.values()]));

  // ── Sorting / table state ────────────────────────────────────────────────

  let sortKey = $state('id');
  let sortDir = $state<1 | -1>(1);

  function toggleSort(key: string) {
    if (sortKey === key) sortDir = sortDir === 1 ? -1 : 1;
    else { sortKey = key; sortDir = 1; }
  }
  function sortIcon(key: string) {
    return sortKey === key ? (sortDir === 1 ? ' ↑' : ' ↓') : '';
  }

  function sortDeltas(ds: DistrictDelta[], key: string, dir: 1 | -1): DistrictDelta[] {
    const bvapPct = (m: DistrictMetrics) => m.vap > 0 ? (m.blackVap / m.vap) * 100 : 0;
    return [...ds].sort((x, y) => {
      let va: number | string = 0, vb: number | string = 0;
      switch (key) {
        case 'id':     va = x.districtId;         vb = y.districtId;         break;
        case 'pop_b':  va = x.b.totalPop;         vb = y.b.totalPop;         break;
        case 'lean_a': va = x.a.partisanLean;     vb = y.a.partisanLean;     break;
        case 'lean_b': va = x.b.partisanLean;     vb = y.b.partisanLean;     break;
        case 'dlean':  va = x.deltaPartisanLean;  vb = y.deltaPartisanLean;  break;
        case 'bvap_a': va = bvapPct(x.a);         vb = bvapPct(y.a);         break;
        case 'bvap_b': va = bvapPct(x.b);         vb = bvapPct(y.b);         break;
        case 'dbvap':  va = bvapPct(x.b)-bvapPct(x.a); vb = bvapPct(y.b)-bvapPct(y.a); break;
        case 'pp_b': {
          va = compactnessB.get(x.matchedBId)?.polsbyPopper ?? 0;
          vb = compactnessB.get(y.matchedBId)?.polsbyPopper ?? 0; break;
        }
      }
      if (typeof va === 'string') {
        const na = parseInt(va), nb = parseInt(vb as string);
        if (!isNaN(na) && !isNaN(nb)) return dir * (na - nb);
        return dir * va.localeCompare(String(vb));
      }
      return dir * ((va as number) - (vb as number));
    });
  }

  const sortedDeltas = $derived(sortDeltas(deltas, sortKey, sortDir));
  const halfN = $derived(Math.ceil(sortedDeltas.length / 2));
  const leftDeltas  = $derived(sortedDeltas.slice(0, halfN));
  const rightDeltas = $derived(sortedDeltas.slice(halfN));

  // ── Format helpers ───────────────────────────────────────────────────────

  function fmtN(n: number) { return Math.round(n).toLocaleString(); }
  function fmtPct(n: number) { return n.toFixed(1) + '%'; }
  function fmtEG(n: number) {
    return `${n > 0 ? 'D' : 'R'}+${(Math.abs(n) * 100).toFixed(1)}%`;
  }
  function fmtBias(n: number) {
    if (Math.abs(n) < 0.5) return 'Neutral';
    return (n > 0 ? 'Dem' : 'Rep') + ` +${Math.abs(n).toFixed(1)}pp`;
  }
  function fmtLean(lean: number) {
    const d = lean - 50;
    if (Math.abs(d) < 0.5) return 'EVEN';
    return d > 0 ? `D+${d.toFixed(1)}%` : `R+${Math.abs(d).toFixed(1)}%`;
  }
  function leanClass(lean: number) {
    const d = lean - 50;
    if (Math.abs(d) < 1) return 'text-gray-500';
    return d > 0 ? 'text-blue-700' : 'text-red-600';
  }
  // Color for Plan B value based on directional change from Plan A
  function bValClass(delta: number, threshold = 0.5) {
    if (Math.abs(delta) < threshold) return 'text-amber-600';
    return delta > 0 ? 'text-emerald-600 font-semibold' : 'text-red-600 font-semibold';
  }
  function bPopClass(delta: number) {
    if (Math.abs(delta) < 50) return 'text-amber-600';
    return delta > 0 ? 'text-emerald-600' : 'text-red-600';
  }
  function arrow(delta: number, threshold = 0.5) {
    if (Math.abs(delta) < threshold) return '';
    return delta > 0 ? ' ↑' : ' ↓';
  }

  // ── SVG: Demographic bar chart ───────────────────────────────────────────

  const BAR_CHART_H = 220;
  const BAR_PAD_L = 36;
  const BAR_PAD_B = 28;
  const BAR_PAD_T = 16;

  // Use the spatial-matched deltas for bar chart (so Plan B bars use the correct matched district)
  const sortedDistrictIds = $derived(
    [...deltas]
      .filter(d => d.a.vap > 0)
      .sort((a, b) => (a.a.blackVap / a.a.vap) - (b.a.blackVap / b.a.vap))
      .map(d => d.districtId)
  );

  const barChartWidth = $derived(
    Math.max(600, sortedDistrictIds.length * 18)
  );
  const barPlotW = $derived(barChartWidth - BAR_PAD_L);
  const barPlotH = BAR_CHART_H - BAR_PAD_T - BAR_PAD_B;
  const barW = $derived(Math.max(3, Math.floor(barPlotW / sortedDistrictIds.length) * 0.38));
  const barGap = $derived(barPlotW / (sortedDistrictIds.length || 1));

  function barX(i: number, offset: number) {
    return BAR_PAD_L + i * barGap + barGap * 0.5 + offset;
  }
  function barY(pct: number) {
    return BAR_PAD_T + barPlotH * (1 - pct / 100);
  }
  function barH(pct: number) {
    return barPlotH * (pct / 100);
  }

  // ── SVG: Seats-votes curve ───────────────────────────────────────────────

  const SV_W = 480;
  const SV_H = 220;
  const SV_PAD_L = 40;
  const SV_PAD_B = 32;
  const SV_PAD_T = 14;
  const SV_PAD_R = 12;
  const svPlotW = SV_W - SV_PAD_L - SV_PAD_R;
  const svPlotH = SV_H - SV_PAD_T - SV_PAD_B;

  function svX(votes: number) { return SV_PAD_L + ((votes - 25) / 50) * svPlotW; }
  function svY(seats: number) { return SV_PAD_T + (1 - seats / 100) * svPlotH; }

  function toPath(curve: SeatVotePoint[]): string {
    if (curve.length === 0) return '';
    return curve
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${svX(p.voteShare).toFixed(1)},${svY(p.seatShare).toFixed(1)}`)
      .join(' ');
  }

  const currentVoteA = $derived((() => {
    const ms = [...planA.metrics.values()];
    const n = ms.length;
    return n > 0 ? ms.reduce((s, m) => s + m.partisanLean, 0) / n : 50;
  })());
  const currentVoteB = $derived((() => {
    const ms = [...planB.metrics.values()];
    const n = ms.length;
    return n > 0 ? ms.reduce((s, m) => s + m.partisanLean, 0) / n : 50;
  })());
  const currentSeatsA = $derived(
    [...planA.metrics.values()].filter(m => m.partisanLean > 50).length / Math.max(1, sA.n) * 100
  );
  const currentSeatsB = $derived(
    [...planB.metrics.values()].filter(m => m.partisanLean > 50).length / Math.max(1, sB.n) * 100
  );

  // ── Hover sync ───────────────────────────────────────────────────────────
  let hoveredA = $state<string | null>(null);
  let hoveredB = $state<string | null>(null);
  const hlA = $derived(
    hoveredA ?? (hoveredB ? (deltas.find(d => d.matchedBId === hoveredB)?.districtId ?? null) : null)
  );
  const hlB = $derived(
    hoveredA ? (deltas.find(d => d.districtId === hoveredA)?.matchedBId ?? null) : hoveredB
  );
  const hoveredDelta = $derived(
    hoveredA ? deltas.find(d => d.districtId === hoveredA) :
    hoveredB ? deltas.find(d => d.matchedBId === hoveredB) :
    null
  );

  // ── Changed districts spotlight ──────────────────────────────────────────
  const changedDeltas = $derived(
    deltas
      .filter(d => {
        const metricChange = Math.abs(d.deltaPartisanLean) > 5 || Math.abs(d.deltaMinorityVapPct) > 5;
        const boundaryChange = displacementDistricts.some(
          dd => dd.districtIdA === d.districtId && dd.displacedPct > 0.05
        );
        return metricChange || boundaryChange;
      })
      .sort((a, b) => Math.abs(b.deltaPartisanLean) - Math.abs(a.deltaPartisanLean))
  );

  // ── Export ───────────────────────────────────────────────────────────────

  function exportCsv() {
    const rows = sortedDeltas.map(d => {
      const bA = d.a.vap > 0 ? (d.a.blackVap / d.a.vap) * 100 : 0;
      const bB = d.b.vap > 0 ? (d.b.blackVap / d.b.vap) * 100 : 0;
      const ppA = (compactnessA.get(d.districtId)?.polsbyPopper ?? 0).toFixed(3);
      const ppB = (compactnessB.get(d.matchedBId)?.polsbyPopper ?? 0).toFixed(3);
      return [
        d.districtId,
        d.isRenumbered ? d.matchedBId : '',
        d.a.totalPop, d.b.totalPop,
        bA.toFixed(1), bB.toFixed(1),
        d.a.minorityVapPct.toFixed(1), d.b.minorityVapPct.toFixed(1),
        d.a.partisanLean.toFixed(1), d.b.partisanLean.toFixed(1),
        ppA, ppB
      ].join(',');
    });
    const header = 'District A,District B (if renumbered),Pop A,Pop B,BVAP% A,BVAP% B,Min% A,Min% B,Lean A,Lean B,PP A,PP B';
    const csv = [header, ...rows].join('\n');
    const a = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })),
      download: 'redistricting-report.csv'
    });
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function printReport() {
    window.print();
  }

  // ── Export maps as PNGs (rasterize the off-screen SVG renders) ───────────

  const EXPORT_W = 760;
  const EXPORT_H = 520;
  const exportColorBy = $derived<ColorByMode | 'delta'>(
    deltaColorBy ? 'delta' : colorBy
  );
  // SvgMap's "delta" mode keys deltas by Plan A district id; remap for Plan B.
  const exportDeltasB = $derived(
    deltas.map(d => ({ ...d, districtId: d.matchedBId }))
  );
  const MODE_LABEL: Record<string, string> = {
    partisan: 'partisan', minority_vap: 'minority-vap', pop: 'population',
    flip: 'changed', competitive_change: 'competitive-change',
    minority_change: 'minority-change', delta: 'changed',
  };
  let exportBox: HTMLDivElement | null = $state(null);

  function slug(s: string): string {
    return s.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 40) || 'plan';
  }

  function svgToPng(svg: SVGSVGElement, filename: string) {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(EXPORT_W));
    clone.setAttribute('height', String(EXPORT_H));
    const xml = new XMLSerializer().serializeToString(clone);
    const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = EXPORT_W * scale;
      canvas.height = EXPORT_H * scale;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, EXPORT_W, EXPORT_H);
        const a = Object.assign(document.createElement('a'), {
          href: canvas.toDataURL('image/png'),
          download: filename,
        });
        a.click();
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  function exportMapPngs() {
    if (!exportBox) return;
    const svgs = [...exportBox.querySelectorAll('svg')];
    if (svgs.length < 2) return;
    const mode = MODE_LABEL[deltaColorBy ?? colorBy] ?? 'map';
    svgToPng(svgs[0] as SVGSVGElement, `plan-a-${slug(planA.entry.label)}-${mode}.png`);
    svgToPng(svgs[1] as SVGSVGElement, `plan-b-${slug(planB.entry.label)}-${mode}.png`);
  }
</script>

<div class="space-y-6 pb-10 print:space-y-4">

  <!-- ── Report header ── -->
  <div class="bg-white rounded-2xl border border-gray-200 shadow-sm p-6 print:shadow-none print:border-0">
    <div class="flex items-start justify-between flex-wrap gap-4">
      <div>
        <p class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1">Redistricting Impact Analysis</p>
        <h2 class="text-xl font-bold text-gray-900 leading-tight">
          <span class="text-blue-700">{planA.entry.label}</span>
          <span class="text-gray-400 font-normal mx-2">vs</span>
          <span class="text-amber-600">{planB.entry.label}</span>
        </h2>
        <p class="text-xs text-gray-400 mt-1.5">
          <span class="text-blue-600 font-medium">A:</span> {planA.entry.provenance}, {planA.entry.year}
          &nbsp;·&nbsp;
          <span class="text-amber-500 font-medium">B:</span> {planB.entry.provenance}, {planB.entry.year}
          &nbsp;·&nbsp;
          {sA.n} districts
          &nbsp;·&nbsp;
          Data: 2020 Census PL 94-171
        </p>
      </div>
      <div class="flex gap-2 print:hidden">
        <button
          onclick={printReport}
          class="flex items-center gap-1.5 px-4 py-2 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50 transition-colors"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
          </svg>
          Print / PDF
        </button>
        <button
          onclick={exportCsv}
          class="flex items-center gap-1.5 px-4 py-2 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50 transition-colors"
        >
          Export CSV
        </button>
        <button
          onclick={exportMapPngs}
          class="flex items-center gap-1.5 px-4 py-2 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50 transition-colors"
          title="Download the two district maps (Plan A &amp; Plan B) for the current view as PNG files"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          Map PNGs
        </button>
      </div>
    </div>
  </div>

  <!-- ── Change Rollup Banner ── -->
  <div class="bg-white rounded-2xl border border-gray-200 shadow-sm p-4">
    <p class="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-3">What Changed (A → B)</p>
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <div class="text-center">
        <div class="text-2xl font-black {nSigChange > 0 ? 'text-gray-800' : 'text-gray-300'}">{nSigChange}</div>
        <div class="text-xs font-medium text-gray-600 mt-0.5">Significantly Changed</div>
        <div class="text-[10px] text-gray-400">&gt;5pp partisan or VRA shift</div>
      </div>
      <div class="text-center">
        <div class="text-2xl font-black {nFlips > 0 ? 'text-purple-700' : 'text-gray-300'}">{nFlips}</div>
        <div class="text-xs font-medium text-gray-600 mt-0.5">Partisan Flips</div>
        <div class="text-[10px] text-gray-400">
          {#if nFlips > 0}
            {deltas.filter(d => d.partisanFlipLabel === 'Gained Dem').length} Gained Dem ·
            {deltas.filter(d => d.partisanFlipLabel === 'Lost Dem').length} Lost Dem
          {:else}
            No D↔R crossings
          {/if}
        </div>
      </div>
      <div class="text-center">
        <div class="text-2xl font-black {nCompChange > 0 ? 'text-amber-600' : 'text-gray-300'}">{nCompChange}</div>
        <div class="text-xs font-medium text-gray-600 mt-0.5">Competitive Seats Changed</div>
        <div class="text-[10px] text-gray-400">46.5%–53.5% Dem threshold</div>
      </div>
      <div class="text-center">
        <div class="text-2xl font-black {nVraChange > 0 ? 'text-emerald-700' : 'text-gray-300'}">{nVraChange}</div>
        <div class="text-xs font-medium text-gray-600 mt-0.5">VRA Demographic Shifts</div>
        <div class="text-[10px] text-gray-400">BVAP or MVAP threshold crossed</div>
      </div>
    </div>
  </div>

  <!-- ── Maps ── -->
  <div class="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden print:overflow-visible">
    <div class="flex items-center justify-between px-4 py-2 border-b border-gray-100 bg-gray-50 flex-wrap gap-2">
      <span class="text-xs font-semibold text-gray-500">District Maps</span>
      <div class="flex gap-1 flex-wrap">
        {#each ([['partisan','Partisan'], ['minority_vap','Minority VAP'], ['pop','Population']] as const) as [val, lbl]}
          <button
            onclick={() => { deltaColorBy = null; onColorByChange?.(val); }}
            class="px-2.5 py-1 rounded-lg text-xs font-medium transition-colors
              {effectiveColorBy === val ? 'bg-blue-600 text-white' : 'text-gray-500 hover:bg-gray-100 border border-gray-200'}"
          >
            {lbl}
          </button>
        {/each}
        <span class="w-px bg-gray-200 mx-0.5 self-stretch shrink-0"></span>
        {#each ([['flip','Flipped'], ['competitive_change','Comp. Change'], ['minority_change','Minority Change']] as const) as [val, lbl]}
          <button
            onclick={() => { deltaColorBy = deltaColorBy === val ? null : val; }}
            class="px-2.5 py-1 rounded-lg text-xs font-medium transition-colors
              {effectiveColorBy === val ? 'bg-violet-600 text-white' : 'text-gray-500 hover:bg-gray-100 border border-gray-200'}"
            title="Color districts by change classification"
          >
            {lbl}
          </button>
        {/each}
      </div>
    </div>
    <!-- Leaflet maps: screen only -->
    <div class="grid grid-cols-2 print:hidden" style="height: 260px;">
      <div class="border-r border-gray-200 h-full">
        <MapPane
          geojson={planA.geojson}
          metrics={planA.metrics}
          colorBy={effectiveColorBy}
          deltaMap={deltaMapA}
          label={planA.entry.label}
          onMapReady={onMapReadyA}
          onHover={(id) => (hoveredA = id)}
          highlightedId={hlA}
        />
      </div>
      <div class="h-full">
        <MapPane
          geojson={planB.geojson}
          metrics={planB.metrics}
          colorBy={effectiveColorBy}
          deltaMap={deltaMapB}
          label={planB.entry.label}
          onMapReady={onMapReadyB}
          onHover={(id) => (hoveredB = id)}
          highlightedId={hlB}
        />
      </div>
    </div>

    <!-- Hover comparison panel: screen only -->
    {#if hoveredDelta}
      {@const bvapA = hoveredDelta.a.vap > 0 ? (hoveredDelta.a.blackVap / hoveredDelta.a.vap) * 100 : 0}
      {@const bvapB = hoveredDelta.b.vap > 0 ? (hoveredDelta.b.blackVap / hoveredDelta.b.vap) * 100 : 0}
      <div class="px-5 py-2 bg-indigo-50 border-t border-indigo-100 text-xs flex gap-4 flex-wrap items-center print:hidden">
        <span class="font-bold text-gray-800">
          A-D{hoveredDelta.districtId} → B-D{hoveredDelta.matchedBId}
          {#if hoveredDelta.isRenumbered}
            <span class="text-[9px] text-violet-600 font-medium ml-1">(renumbered)</span>
          {/if}
        </span>
        <span>
          Lean:
          <span class="{leanClass(hoveredDelta.a.partisanLean)} font-bold">{fmtLean(hoveredDelta.a.partisanLean)}</span>
          →
          <span class="{leanClass(hoveredDelta.b.partisanLean)} font-bold">{fmtLean(hoveredDelta.b.partisanLean)}</span>
        </span>
        <span>Pop: {fmtN(hoveredDelta.a.totalPop)} → {fmtN(hoveredDelta.b.totalPop)}</span>
        <span>Black VAP: {bvapA.toFixed(1)}% → {bvapB.toFixed(1)}%</span>
        <span>Minority VAP: {hoveredDelta.a.minorityVapPct.toFixed(1)}% → {hoveredDelta.b.minorityVapPct.toFixed(1)}%</span>
      </div>
    {/if}

    <!-- SVG maps: print only -->
    <div class="hidden print:grid print:grid-cols-2 gap-4 px-4 py-3">
      <SvgMap
        geojson={planA.geojson}
        metrics={planA.metrics}
        {colorBy}
        deltaMap={deltaMapA}
        label={planA.entry.label}
        width={340}
        height={230}
      />
      <SvgMap
        geojson={planB.geojson}
        metrics={planB.metrics}
        {colorBy}
        deltaMap={deltaMapB}
        label={planB.entry.label}
        width={340}
        height={230}
      />
    </div>

    <!-- Legend -->
    <div class="px-5 py-2 border-t border-gray-100 flex items-center gap-5 text-[11px] text-gray-500 bg-gray-50 flex-wrap">
      {#if effectiveColorBy === 'partisan'}
        {#each [
          ['Safe R (<40%)', '#bc131e'], ['Lean R (40-45%)', '#eb4956'], ['Competitive R (45-50%)', '#c36e9e'],
          ['Competitive D (50-55%)', '#7279db'], ['Lean D (55-60%)', '#3c6ebf'], ['Safe D (>60%)', '#1f4bae']
        ] as [t, c]}
          <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm shrink-0" style="background:{c}"></span>{t}</span>
        {/each}
      {:else if effectiveColorBy === 'minority_vap'}
        {#each [
          ['≥50% Majority', '#5c2d91'], ['37–50% Influence', '#8b5cf6'], ['25–37%', '#a78bfa'],
          ['15–25%', '#ddd6fe'], ['<15%', '#f5f3ff']
        ] as [t, c]}
          <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm shrink-0 border border-gray-200" style="background:{c}"></span>{t}</span>
        {/each}
      {:else if effectiveColorBy === 'pop'}
        {#each [['Higher', '#14532d'], ['Same (±0.5%)', '#e5e7eb'], ['Lower', '#bbf7d0']] as [t, c]}
          <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm shrink-0 border border-gray-200" style="background:{c}"></span>{t}</span>
        {/each}
      {:else if effectiveColorBy === 'flip'}
        <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-[#2563eb] shrink-0"></span>Gained Dem</span>
        <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-[#dc2626] shrink-0"></span>Lost Dem</span>
        <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-[#d1d5db] shrink-0"></span>Unchanged</span>
      {:else if effectiveColorBy === 'competitive_change'}
        <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-[#16a34a] shrink-0"></span>Gained Competitive</span>
        <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-[#f97316] shrink-0"></span>Lost Competitive</span>
        <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-[#d1d5db] shrink-0"></span>Unchanged</span>
      {:else}
        <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-[#7c3aed] shrink-0"></span>Gained BVAP/MVAP</span>
        <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-[#d97706] shrink-0"></span>Lost BVAP/MVAP</span>
        <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-[#d1d5db] shrink-0"></span>Unchanged</span>
      {/if}
    </div>
  </div>

  <!-- ── Changed Districts Spotlight ── -->
  {#if changedDeltas.length > 0}
  <section class="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden print:overflow-visible">
    <div class="px-5 py-3 border-b border-gray-100 bg-gray-50">
      <h3 class="text-sm font-semibold text-gray-800">
        Changed Districts
        <span class="ml-1.5 text-xs font-normal text-gray-400">({changedDeltas.length} of {deltas.length} shifted &gt;5pp)</span>
      </h3>
      <p class="text-[11px] text-gray-400 mt-0.5">
        Left map: Plan A boundaries colored by partisan shift. Blue = D gain, red = R gain, gray = stable (&lt;5pp). Amber badge = minority VAP shift &gt;5pp (VRA-relevant).
      </p>
    </div>
    <div class="p-5">
      <div class="flex gap-6 flex-wrap">
        <!-- Delta choropleth -->
        <div class="shrink-0">
          <SvgMap
            geojson={planA.geojson}
            metrics={planA.metrics}
            colorBy="delta"
            {deltas}
            width={260}
            height={200}
          />
          <div class="flex items-center gap-2.5 mt-1.5 flex-wrap text-[10px] text-gray-500">
            <span class="flex items-center gap-1"><span class="w-3 h-2 rounded-sm bg-[#1d4ed8] inline-block"></span>D+10+</span>
            <span class="flex items-center gap-1"><span class="w-3 h-2 rounded-sm bg-[#93c5fd] inline-block"></span>D+5–10</span>
            <span class="flex items-center gap-1"><span class="w-3 h-2 rounded-sm bg-[#fcd34d] inline-block"></span>Minority VAP +5</span>
            <span class="flex items-center gap-1"><span class="w-3 h-2 rounded-sm bg-[#e5e7eb] inline-block"></span>Stable</span>
            <span class="flex items-center gap-1"><span class="w-3 h-2 rounded-sm bg-[#fca5a5] inline-block"></span>R+5–10</span>
            <span class="flex items-center gap-1"><span class="w-3 h-2 rounded-sm bg-[#b91c1c] inline-block"></span>R+10+</span>
          </div>
        </div>
        <!-- Changed district cards -->
        <div class="flex-1 min-w-[260px]">
          <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {#each changedDeltas as d}
              {@const bvapA = d.a.vap > 0 ? (d.a.blackVap / d.a.vap) * 100 : 0}
              {@const bvapB = d.b.vap > 0 ? (d.b.blackVap / d.b.vap) * 100 : 0}
              <div class="border rounded-xl p-2.5 {d.minorityFlagged ? 'bg-amber-50 border-amber-200' : 'bg-gray-50 border-gray-200'}">
                <div class="flex items-center gap-1 mb-1">
                  <span class="text-[11px] font-bold text-gray-800">D{d.districtId}</span>
                  {#if d.isRenumbered}
                    <span class="text-[9px] text-violet-600 font-medium">→{d.matchedBId}</span>
                  {/if}
                  {#if d.minorityFlagged}
                    <span class="ml-auto text-[9px] bg-amber-200 text-amber-700 px-1 rounded font-bold">VRA</span>
                  {/if}
                </div>
                <div class="text-[11px] flex items-center gap-1">
                  <span class="{leanClass(d.a.partisanLean)}">{fmtLean(d.a.partisanLean)}</span>
                  <span class="text-gray-300">→</span>
                  <span class="{leanClass(d.b.partisanLean)} font-semibold">{fmtLean(d.b.partisanLean)}</span>
                </div>
                <div class="text-[10px] text-gray-500 mt-0.5">
                  BVAP: {bvapA.toFixed(1)}% → <span class="{bValClass(bvapB - bvapA)}">{bvapB.toFixed(1)}%</span>
                </div>
              </div>
            {/each}
          </div>
        </div>
      </div>
    </div>
  </section>
  {/if}

  <!-- ── Score cards: Population Displacement ── -->
  {#if displacement}
  <section class="bg-red-50 rounded-2xl border border-red-200 shadow-sm p-4">
    <div class="flex items-start justify-between mb-3">
      <div>
        <h3 class="text-xs font-bold text-red-700 uppercase tracking-widest">Voter Disruption</h3>
        <p class="text-[11px] text-red-500 mt-0.5">
          Residents counted as moved when their Plan B district number differs from Plan A
          (same-number comparison) · method: {displacement.method.replace('_', ' ')}
        </p>
      </div>
    </div>
    <div class="grid grid-cols-2 sm:grid-cols-3 gap-3">
      <div class="bg-white rounded-xl border border-red-200 p-3 text-center">
        <div class="text-2xl font-bold text-gray-800">{fmtPop(displacement.displacedPop)}</div>
        <div class="text-xs font-medium text-gray-500 mt-0.5">People Displaced</div>
        <div class="text-[11px] text-gray-400">{(displacement.displacedPct * 100).toFixed(1)}% of total</div>
      </div>
      <div class="bg-white rounded-xl border border-gray-200 p-3 text-center">
        <div class="text-2xl font-bold text-gray-500">{fmtPop(displacement.minRequiredDisplacedPop)}</div>
        <div class="text-xs font-medium text-gray-500 mt-0.5">Min. Required</div>
        <div class="text-[11px] text-gray-400">{(displacement.minRequiredDisplacedPct * 100).toFixed(1)}% of total</div>
      </div>
      <div class="bg-white rounded-xl border border-red-300 p-3 text-center col-span-2 sm:col-span-1">
        <div class="text-2xl font-bold text-red-600">{fmtPop(displacement.excessDisplacedPop)}</div>
        <div class="text-xs font-semibold text-red-600 mt-0.5">Excess Displacement</div>
        <div class="text-[11px] text-red-400">{(displacement.excessDisplacedPct * 100).toFixed(1)}% — beyond what was needed</div>
      </div>
    </div>
    <p class="text-[11px] text-red-400 mt-2 italic">
      {displacement.districtCount}-district plan · total population {fmtPop(displacement.totalPop)}
    </p>
    <p class="text-[10px] text-red-400 mt-1 italic">
      "Min. Required" assumes a redraw that moves only the people needed to equalize district sizes
      (an up-to-size target). Between censuses — or for a court-ordered remedy with two competing
      maps — the true minimum is much smaller, sometimes zero, so treat "Excess" as an upper tail,
      not a precise measure of manipulation. Voter disruption itself (people who changed districts)
      is independent of that caveat and is always worth reporting.
    </p>

    <!-- Population movement matrix: every Plan B district that receives residents -->
    {#if displacementDistricts.length > 0}
      {@const movers = displacementDistricts
        .filter(d => d.displacedFromA > 0)
        .sort((a, b) => b.displacedFromA - a.displacedFromA)}
      {#if movers.length > 0}
        <div class="mt-3 bg-white rounded-xl border border-red-200 p-3">
          <p class="text-xs font-semibold text-red-700 mb-2">Cross-District Population Movement</p>
          <p class="text-[10px] text-red-400 mb-2">
            Every destination that received residents from a displaced Plan A district is listed —
            not just the largest overlap. A district appears even when Plan B keeps the same number
            (e.g. old CD7 retains only 12% of its area as new CD7; 88% of its population moves).
          </p>
          <div class="overflow-x-auto">
            <table class="w-full text-xs border-collapse">
              <thead>
                <tr class="border-b border-red-200 bg-red-50">
                  <th class="px-3 py-1.5 text-left text-red-600 font-semibold">From (Plan A)</th>
                  <th class="px-3 py-1.5 text-left text-red-600 font-semibold">Moved to (Plan B)</th>
                  <th class="px-3 py-1.5 text-right text-red-600 font-semibold">People</th>
                  <th class="px-3 py-1.5 text-right text-red-600 font-semibold">% of District</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-red-100">
                {#each movers as m}
                  {@const dests = m.movedTo.filter(t => t.districtIdB !== m.districtIdA && t.pop > 0)}
                  {#if dests.length > 0}
                    {#each dests as dest, di}
                      <tr class="hover:bg-red-50">
                        {#if di === 0}
                          <td
                            rowspan={dests.length}
                            class="px-3 py-1.5 font-semibold text-gray-800 align-top">D{m.districtIdA}</td>
                        {/if}
                        <td class="px-3 py-1.5 text-gray-600">D{dest.districtIdB}</td>
                        <td class="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPop(dest.pop)}</td>
                        <td class="px-3 py-1.5 text-right font-mono tabular-nums text-gray-500">
                          {(dest.pct * 100).toFixed(1)}%
                        </td>
                      </tr>
                    {/each}
                  {:else}
                    {#if m.displacedPct > 0}
                      <tr class="hover:bg-red-50">
                        <td class="px-3 py-1.5 font-semibold text-gray-800">D{m.districtIdA}</td>
                        <td class="px-3 py-1.5 text-gray-600 italic">— (no resolvable destination)</td>
                        <td class="px-3 py-1.5 text-right font-mono tabular-nums">{fmtPop(m.displacedFromA)}</td>
                        <td class="px-3 py-1.5 text-right font-mono tabular-nums text-gray-500">
                          {(m.displacedPct * 100).toFixed(1)}%
                        </td>
                      </tr>
                    {/if}
                  {/if}
                {/each}
              </tbody>
            </table>
          </div>
        </div>
      {/if}
    {/if}
  </section>
  {/if}

  <!-- ── Score cards: Population & Compactness ── -->
  <section>
    <h3 class="text-xs font-bold text-gray-400 uppercase tracking-widest mb-3 px-0.5">Population &amp; Compactness</h3>
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
      <ScoreCard
        label="Max Population Deviation"
        description="Max % deviation from ideal district size. Lower = more equal."
        a={sA.maxDev}
        b={sB.maxDev}
        fmt="pct1"
        betterWhen="lower"
      />
      <ScoreCard
        label="Polsby-Popper (avg)"
        description="Higher = more compact. A perfect circle = 1.0. Typical districts score 0.10–0.30; below 0.10 often indicates irregular 'tentacle' shapes."
        a={avgPPA}
        b={avgPPB}
        fmt="dec3"
        betterWhen="higher"
      />
      <ScoreCard
        label="Convex Hull Ratio (avg)"
        description="Higher = more compact. Compares each district to its tightest surrounding shape — 1.0 means no irregular notches or peninsulas. Typical range: 0.60–0.90."
        a={avgCHRA}
        b={avgCHRB}
        fmt="dec3"
        betterWhen="higher"
      />
      <ScoreCard
        label="County Splits"
        description="Counties divided across multiple districts. Lower = fewer splits."
        a={countySplitsA ?? 0}
        b={countySplitsB ?? 0}
        fmt="int"
        betterWhen="lower"
        loading={countySplitsA === null || countySplitsB === null}
      />
    </div>
  </section>

  <!-- ── Score cards: Representation ── -->
  <section>
    <h3 class="text-xs font-bold text-gray-400 uppercase tracking-widest mb-3 px-0.5">Representation &amp; Demographics</h3>
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
      <ScoreCard
        label="Majority-Minority Districts"
        description="Districts where minority VAP exceeds 50%."
        a={sA.mmDistricts}
        b={sB.mmDistricts}
        fmt="int"
        betterWhen="higher"
      />
      <ScoreCard
        label="Black VAP Majority Districts"
        description="Districts where Black VAP exceeds 50% (VRA-relevant)."
        a={sA.bvapMaj}
        b={sB.bvapMaj}
        fmt="int"
        betterWhen="higher"
      />
      <ScoreCard
        label="Safe Seat % (>7% margin)"
        description="% of districts won by >7 points. FDGA reported 97% safe in 2024 GA legislative elections."
        a={(threshA.safetyTiers['Safe R'] + threshA.safetyTiers['Lean R'] + threshA.safetyTiers['Lean D'] + threshA.safetyTiers['Safe D']) / Math.max(1, sA.n) * 100}
        b={(threshB.safetyTiers['Safe R'] + threshB.safetyTiers['Lean R'] + threshB.safetyTiers['Lean D'] + threshB.safetyTiers['Safe D']) / Math.max(1, sB.n) * 100}
        fmt="pct1"
        betterWhen="neutral"
      />
      <ScoreCard
        label="Competitive Districts"
        description="Districts within 7% margin (46.5%–53.5% Dem). FDGA A-grade: 2–6 Senate, 11–20 House."
        a={threshA.competitive}
        b={threshB.competitive}
        fmt="int"
        betterWhen="neutral"
      />
    </div>
  </section>

  <!-- ── Threshold Analysis (R script 4 / script 8 equivalents) ── -->
  <section class="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden print:overflow-visible">
    <div class="px-5 py-3 border-b border-gray-100 bg-gray-50">
      <h3 class="text-sm font-semibold text-gray-800">Threshold Analysis</h3>
      <p class="text-[11px] text-gray-400 mt-0.5">
        Two perspectives: how competitive and partisan the districts are, and how the districts
        land on demographic (VRA) thresholds. Majority ≥50%, Influence 37%–50%.
      </p>
    </div>
    <div class="p-5 space-y-6">
      <!-- Partisan lean & competitiveness -->
      <div>
        <p class="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">Partisan Lean &amp; Competitiveness</p>
        <div class="overflow-x-auto">
          <table class="w-full text-xs border-collapse">
            <thead>
              <tr class="border-b border-gray-200 bg-gray-50">
                <th class="px-3 py-2 text-left text-gray-600 font-semibold">Category</th>
                <th class="px-3 py-2 text-center text-blue-600 font-semibold">Plan A</th>
                <th class="px-3 py-2 text-center text-amber-600 font-semibold">Plan B</th>
                <th class="px-3 py-2 text-center text-gray-400 font-semibold">Δ</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100">
              {#each [
                { label: 'Competitive Districts (46.5%–53.5% Dem)', a: threshA.competitive,   b: threshB.competitive },
                { label: 'Democratic Districts (≥50% Dem)',         a: threshA.demDistricts,  b: threshB.demDistricts },
                { label: 'Republican Districts (<50% Dem)',         a: threshA.repDistricts,  b: threshB.repDistricts },
              ] as row}
                {@const diff = row.b - row.a}
                <tr class="hover:bg-gray-50">
                  <td class="px-3 py-1.5 text-gray-700">{row.label}</td>
                  <td class="px-3 py-1.5 text-center font-semibold text-blue-700">{row.a}</td>
                  <td class="px-3 py-1.5 text-center font-semibold text-amber-600">{row.b}</td>
                  <td class="px-3 py-1.5 text-center font-semibold {diff > 0 ? 'text-emerald-600' : diff < 0 ? 'text-red-600' : 'text-gray-400'}">
                    {diff > 0 ? `+${diff}` : diff === 0 ? '—' : diff}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>

      <!-- Safety tier breakdown (R script 8 equivalent) -->
      <div>
        <p class="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">Partisan Safety Tiers</p>
        <div class="overflow-x-auto">
          <table class="w-full text-xs border-collapse">
            <thead>
              <tr class="border-b border-gray-200 bg-gray-50">
                <th class="px-3 py-1.5 text-left text-gray-600 font-semibold">Tier</th>
                <th class="px-3 py-1.5 text-center text-blue-600 font-semibold">Plan A</th>
                <th class="px-3 py-1.5 text-center text-amber-600 font-semibold">Plan B</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100">
              {#each [
                { tier: 'Safe R',        color: 'text-red-700',    bgA: '#bc131e' },
                { tier: 'Lean R',        color: 'text-red-500',    bgA: '#eb4956' },
                { tier: 'Competitive R', color: 'text-pink-600',   bgA: '#c36e9e' },
                { tier: 'Competitive D', color: 'text-indigo-500', bgA: '#7279db' },
                { tier: 'Lean D',        color: 'text-blue-600',   bgA: '#3c6ebf' },
                { tier: 'Safe D',        color: 'text-blue-800',   bgA: '#1f4bae' },
              ] as row}
                <tr class="hover:bg-gray-50">
                  <td class="px-3 py-1.5 flex items-center gap-2">
                    <span class="w-3 h-3 rounded-sm shrink-0" style="background:{row.bgA}"></span>
                    <span class="{row.color} font-medium">{row.tier}</span>
                  </td>
                  <td class="px-3 py-1.5 text-center font-semibold text-blue-700">{threshA.safetyTiers[row.tier] ?? 0}</td>
                  <td class="px-3 py-1.5 text-center font-semibold text-amber-600">{threshB.safetyTiers[row.tier] ?? 0}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <p class="text-[10px] text-gray-400 mt-2 leading-relaxed">
          <strong class="text-gray-500">How tiers are defined:</strong>
          <span class="text-gray-400">Competitive</span> = race within 7 points
          (Dem 46.5%–53.5%) · <span class="text-gray-400">Lean</span> = won by 7–20 points
          (Dem 40%–46.5% / 53.5%–60%) · <span class="text-gray-400">Safe</span> = won by more
          than 20 points (Dem &lt;40% / &gt;60%). Tiers are neutral — "Lean R" and "Lean D" mirror
          each other.
        </p>
      </div>

      <!-- Demographic threshold analysis -->
      <div>
        <p class="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">Demographic Threshold Analysis</p>
        <div class="overflow-x-auto">
          <table class="w-full text-xs border-collapse">
            <thead>
              <tr class="border-b border-gray-200 bg-gray-50">
                <th class="px-3 py-2 text-left text-gray-600 font-semibold">Category</th>
                <th class="px-3 py-2 text-center text-blue-600 font-semibold">Plan A</th>
                <th class="px-3 py-2 text-center text-amber-600 font-semibold">Plan B</th>
                <th class="px-3 py-2 text-center text-gray-400 font-semibold">Δ</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100">
              {#each [
                { label: 'Black VAP — Majority (≥50%)',          a: threshA.bvapMaj, b: threshB.bvapMaj },
                { label: 'Black VAP — Influence (37%–50%)',      a: threshA.bvapInf, b: threshB.bvapInf },
                { label: 'Minority VAP — Majority (≥50%)',       a: threshA.mvapMaj, b: threshB.mvapMaj },
                { label: 'Minority VAP — Influence (37%–50%)',   a: threshA.mvapInf, b: threshB.mvapInf },
                { label: 'Hispanic VAP — Majority (≥50%)',       a: threshA.hvapMaj, b: threshB.hvapMaj },
                { label: 'Hispanic VAP — Influence (37%–50%)',   a: threshA.hvapInf, b: threshB.hvapInf },
                { label: 'Asian VAP — Majority (≥50%)',          a: threshA.avapMaj, b: threshB.avapMaj },
                { label: 'Asian VAP — Influence (37%–50%)',      a: threshA.avapInf, b: threshB.avapInf },
              ] as row}
                {@const diff = row.b - row.a}
                <tr class="hover:bg-gray-50">
                  <td class="px-3 py-1.5 text-gray-700">{row.label}</td>
                  <td class="px-3 py-1.5 text-center font-semibold text-blue-700">{row.a}</td>
                  <td class="px-3 py-1.5 text-center font-semibold text-amber-600">{row.b}</td>
                  <td class="px-3 py-1.5 text-center font-semibold {diff > 0 ? 'text-emerald-600' : diff < 0 ? 'text-red-600' : 'text-gray-400'}">
                    {diff > 0 ? `+${diff}` : diff === 0 ? '—' : diff}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <p class="text-[10px] text-gray-400 mt-2 leading-relaxed">
          Black VAP uses <code>pct_bvp</code> (Black alone or in combination — the standard VRA
          measure) when available, falling back to <code>pct_bvap_al</code> (Black alone).
          Minority VAP = all non-white VAP.
        </p>
      </div>
    </div>
  </section>

  <!-- ── Score cards: Partisan fairness ── -->
  <section>
    <h3 class="text-xs font-bold text-gray-400 uppercase tracking-widest mb-3 px-0.5">Partisan Fairness</h3>
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
      <ScoreCard
        label="Dem Seats (lean &gt;50%)"
        description="Districts where Dem partisan lean exceeds 50%."
        a={sA.demSeats}
        b={sB.demSeats}
        fmt="int"
        betterWhen="neutral"
      />
      <ScoreCard
        label="Efficiency Gap"
        description="(Wasted Dem votes − Wasted Rep votes) ÷ total. Pos = Dem wins more wasted votes."
        a={fairnessA.efficiencyGap * 100}
        b={fairnessB.efficiencyGap * 100}
        fmt="pct1"
        betterWhen="neutral"
      />
      <ScoreCard
        label="Mean-Median Difference"
        description="Mean Dem vote share minus median. Negative = Rep structural advantage."
        a={fairnessA.meanMedian * 100}
        b={fairnessB.meanMedian * 100}
        fmt="pct1"
        betterWhen="neutral"
      />
      <ScoreCard
        label="Partisan Bias"
        description="At uniform 50% vote share, Dem seat share minus 50%. Pos = Dem structural advantage."
        a={biasA}
        b={biasB}
        fmt="pct1"
        betterWhen="neutral"
      />
    </div>

    <!-- Fairness interpretation note -->
    <div class="mt-3 bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-xs text-gray-500 leading-relaxed">
      <strong class="text-gray-700">Reading fairness metrics:</strong>
      An efficiency gap above ±8% is considered a potential partisan gerrymander by some courts.
      The mean-median difference measures asymmetry — a large negative value indicates votes are
      "packed" such that one party consistently wins narrow victories while the other wins landslides.
      Partisan bias tests what happens when both parties get exactly 50% of the vote.
    </div>
  </section>

  <!-- ── Demographic bar chart ── -->
  <section class="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden print:overflow-visible">
    <div class="px-5 py-3 border-b border-gray-100 bg-gray-50">
      <h3 class="text-sm font-semibold text-gray-800">Black Voting-Age Population by District</h3>
      <p class="text-[11px] text-gray-400 mt-0.5">
        Districts sorted left→right by Plan A Black VAP %.
        Red dashed line = 50% majority threshold.
        <span class="text-blue-600 font-medium">■ Plan A</span>
        &nbsp;
        <span class="text-amber-500 font-medium">■ Plan B</span>
      </p>
    </div>
    <div class="overflow-x-auto print:overflow-visible px-4 py-4">
      <svg
        width={barChartWidth + BAR_PAD_L}
        height={BAR_CHART_H}
        style="display:block;"
      >
        <!-- Grid lines & y-axis labels -->
        {#each [0, 25, 50, 75, 100] as yVal}
          {@const y = barY(yVal)}
          <line
            x1={BAR_PAD_L} y1={y}
            x2={barChartWidth + BAR_PAD_L} y2={y}
            stroke={yVal === 50 ? '#ef4444' : '#e5e7eb'}
            stroke-width={yVal === 50 ? 1.5 : 0.5}
            stroke-dasharray={yVal === 50 ? '5,3' : 'none'}
          />
          <text x={BAR_PAD_L - 4} y={y + 3} text-anchor="end" font-size="9" fill="#9ca3af">{yVal}%</text>
        {/each}

        <!-- Bars -->
        {#each sortedDistrictIds as distId, i}
          {@const delta = deltas.find(d => d.districtId === distId)}
          {@const mA = delta?.a}
          {@const mB = delta?.b}
          {@const bvapA = mA && mA.vap > 0 ? (mA.blackVap / mA.vap) * 100 : 0}
          {@const bvapB = mB && mB.vap > 0 ? (mB.blackVap / mB.vap) * 100 : 0}
          <!-- Plan A bar -->
          <rect
            x={barX(i, -barW - 1)}
            y={barY(bvapA)}
            width={barW}
            height={barH(bvapA)}
            fill="#3b82f6"
            opacity="0.85"
          />
          <!-- Plan B bar -->
          <rect
            x={barX(i, 1)}
            y={barY(bvapB)}
            width={barW}
            height={barH(bvapB)}
            fill="#f59e0b"
            opacity="0.85"
          />
          <!-- District label (only if not too crowded) -->
          {#if sortedDistrictIds.length <= 56}
            <text
              x={barX(i, 0)}
              y={BAR_CHART_H - BAR_PAD_B + 10}
              text-anchor="middle"
              font-size="8"
              fill="#9ca3af"
            >{distId}</text>
          {/if}
        {/each}

        <!-- x-axis line -->
        <line
          x1={BAR_PAD_L} y1={barY(0)}
          x2={barChartWidth + BAR_PAD_L} y2={barY(0)}
          stroke="#d1d5db" stroke-width="1"
        />
      </svg>
    </div>
  </section>

  <!-- ── Seats-votes curve ── -->
  <section class="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden print:overflow-visible">
    <div class="px-5 py-3 border-b border-gray-100 bg-gray-50">
      <h3 class="text-sm font-semibold text-gray-800">Seats-Votes Responsiveness Curve</h3>
      <p class="text-[11px] text-gray-400 mt-0.5">
        Shows projected Dem seat share at each hypothetical uniform vote swing.
        Gray diagonal = proportional outcome.
        Dots = current partisan composition.
      </p>
    </div>
    <div class="px-6 py-5 flex flex-wrap gap-8 items-start">
      <svg width={SV_W} height={SV_H} style="display:block; overflow:visible;">
        <!-- Grid -->
        {#each [25, 37.5, 50, 62.5, 75] as xV}
          <line x1={svX(xV)} y1={SV_PAD_T} x2={svX(xV)} y2={SV_H - SV_PAD_B} stroke="#e5e7eb" stroke-width="0.5" />
          <text x={svX(xV)} y={SV_H - SV_PAD_B + 12} text-anchor="middle" font-size="9" fill="#9ca3af">{xV}%</text>
        {/each}
        {#each [0, 25, 50, 75, 100] as yV}
          <line x1={SV_PAD_L} y1={svY(yV)} x2={SV_W - SV_PAD_R} y2={svY(yV)} stroke="#e5e7eb" stroke-width="0.5" />
          <text x={SV_PAD_L - 4} y={svY(yV) + 3} text-anchor="end" font-size="9" fill="#9ca3af">{yV}%</text>
        {/each}

        <!-- Proportionality reference diagonal -->
        <line
          x1={svX(25)} y1={svY(0)}
          x2={svX(75)} y2={svY(100)}
          stroke="#9ca3af" stroke-width="0.8" stroke-dasharray="4,3"
        />
        <!-- 50-50 crosshairs -->
        <line x1={svX(50)} y1={SV_PAD_T} x2={svX(50)} y2={SV_H - SV_PAD_B} stroke="#d1d5db" stroke-width="0.8" />
        <line x1={SV_PAD_L} y1={svY(50)} x2={SV_W - SV_PAD_R} y2={svY(50)} stroke="#d1d5db" stroke-width="0.8" />

        <!-- Plan A curve -->
        {#if toPath(svCurveA)}
          <path d={toPath(svCurveA)} fill="none" stroke="#3b82f6" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
        {/if}
        <!-- Plan B curve -->
        {#if toPath(svCurveB)}
          <path d={toPath(svCurveB)} fill="none" stroke="#f59e0b" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
        {/if}

        <!-- Current position dots -->
        <circle cx={svX(currentVoteA)} cy={svY(currentSeatsA)} r="5" fill="#3b82f6" stroke="white" stroke-width="1.5" />
        <circle cx={svX(currentVoteB)} cy={svY(currentSeatsB)} r="5" fill="#f59e0b" stroke="white" stroke-width="1.5" />

        <!-- Axis labels -->
        <text x={SV_PAD_L + svPlotW / 2} y={SV_H} text-anchor="middle" font-size="10" fill="#6b7280" font-weight="600">Dem Vote Share →</text>
        <text x={8} y={SV_PAD_T + svPlotH / 2} text-anchor="middle" font-size="10" fill="#6b7280" font-weight="600" transform={`rotate(-90, 8, ${SV_PAD_T + svPlotH / 2})`}>Dem Seats →</text>
      </svg>

      <!-- Partisan summary box -->
      <div class="flex-1 min-w-52 space-y-4">
        <div>
          <p class="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">At Current Vote Share</p>
          <div class="space-y-1.5 text-sm">
            <div class="flex items-center justify-between">
              <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-full bg-blue-500 inline-block"></span>Plan A</span>
              <span class="font-semibold tabular-nums">{fmtPct(currentVoteA)} votes → {sA.demSeats}D / {sA.repSeats}R</span>
            </div>
            <div class="flex items-center justify-between">
              <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-full bg-amber-500 inline-block"></span>Plan B</span>
              <span class="font-semibold tabular-nums">{fmtPct(currentVoteB)} votes → {sB.demSeats}D / {sB.repSeats}R</span>
            </div>
          </div>
        </div>
        <div>
          <p class="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">Partisan Bias (at 50% vote)</p>
          <div class="space-y-1 text-sm">
            <div class="flex justify-between">
              <span class="text-blue-700 font-medium">Plan A</span>
              <span class="font-semibold">{fmtBias(biasA)}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-amber-600 font-medium">Plan B</span>
              <span class="font-semibold">{fmtBias(biasB)}</span>
            </div>
          </div>
        </div>
        <div>
          <p class="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">Efficiency Gap</p>
          <div class="space-y-1 text-sm">
            <div class="flex justify-between">
              <span class="text-blue-700 font-medium">Plan A</span>
              <span class="font-semibold">{fmtEG(fairnessA.efficiencyGap)}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-amber-600 font-medium">Plan B</span>
              <span class="font-semibold">{fmtEG(fairnessB.efficiencyGap)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- ── District comparison table (2-column layout) ── -->
  <section class="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden print:overflow-visible">
    <div class="px-5 py-3 border-b border-gray-100 bg-gray-50 flex items-center justify-between flex-wrap gap-3">
      <div>
        <h3 class="text-sm font-semibold text-gray-800">District-Level Comparison</h3>
        <p class="text-[11px] text-gray-400 mt-0.5">
          {sortedDeltas.length} districts · click headers to sort ·
          <span class="text-violet-600 font-medium">→</span> = renumbered district ·
          Δ columns are signed point changes (B − A)
        </p>
      </div>
      <div class="flex items-center gap-4 text-[11px] text-gray-500 flex-wrap">
        <span><span class="text-blue-600 font-bold">A</span> = Baseline &nbsp;·&nbsp; <span class="text-amber-600 font-bold">B</span> = Comparison</span>
        <span class="text-emerald-600 font-semibold">↑</span> = B higher &nbsp;
        <span class="text-red-500 font-semibold">↓</span> = B lower
      </div>
    </div>

    <div class="grid grid-cols-2 divide-x divide-gray-200">
      {#each [leftDeltas, rightDeltas] as half}
        <div class="overflow-x-auto print:overflow-visible">
          <table class="w-full text-[11px] border-collapse">
            <thead>
              <tr class="border-b border-gray-200 bg-gray-50 text-gray-500 sticky top-0">
                <th
                  class="px-2 py-2 text-left font-semibold cursor-pointer hover:bg-gray-100 whitespace-nowrap"
                  onclick={() => toggleSort('id')}
                >D#{sortIcon('id')}</th>
                <th class="px-1 py-2 text-right text-blue-600 font-semibold">Pop A</th>
                <th
                  class="px-1 py-2 text-right font-semibold cursor-pointer hover:bg-gray-100 whitespace-nowrap"
                  onclick={() => toggleSort('pop_b')}
                >Pop B{sortIcon('pop_b')}</th>
                <th class="px-1 py-2 text-right font-semibold whitespace-nowrap" title="Pop B deviation from ideal district size">Pop Dev%</th>
                <th
                  class="px-1 py-2 text-right text-blue-600 font-semibold cursor-pointer hover:bg-gray-100 whitespace-nowrap"
                  onclick={() => toggleSort('lean_a')}
                >Lean A{sortIcon('lean_a')}</th>
                <th
                  class="px-1 py-2 text-right font-semibold cursor-pointer hover:bg-gray-100 whitespace-nowrap"
                  onclick={() => toggleSort('lean_b')}
                >Lean B{sortIcon('lean_b')}</th>
                <th class="px-1 py-2 text-left font-semibold whitespace-nowrap text-gray-400">Partisan Δ</th>
                <th
                  class="px-1 py-2 text-right text-blue-600 font-semibold cursor-pointer hover:bg-gray-100 whitespace-nowrap"
                  onclick={() => toggleSort('bvap_a')}
                >BVAP A{sortIcon('bvap_a')}</th>
                <th
                  class="px-1 py-2 text-right font-semibold cursor-pointer hover:bg-gray-100 whitespace-nowrap"
                  onclick={() => toggleSort('bvap_b')}
                >BVAP B{sortIcon('bvap_b')}</th>
                <th class="px-1 py-2 text-left font-semibold whitespace-nowrap text-gray-400">BVAP Δ</th>
                <th class="px-1 py-2 text-left font-semibold whitespace-nowrap text-gray-400">MVAP Δ</th>
                <th
                  class="px-1 py-2 text-right text-blue-600 font-semibold cursor-pointer hover:bg-gray-100"
                  onclick={() => toggleSort('pp_b')}
                  title="Polsby-Popper compactness"
                >PP A</th>
                <th
                  class="px-1 py-2 text-right font-semibold cursor-pointer hover:bg-gray-100"
                  onclick={() => toggleSort('pp_b')}
                  title="Polsby-Popper compactness"
                >PP B{sortIcon('pp_b')}</th>
              </tr>
            </thead>
            <tbody>
              {#each half as d (d.districtId)}
                {@const bvapA = d.a.vap > 0 ? (d.a.blackVap / d.a.vap) * 100 : 0}
                {@const bvapB = d.b.vap > 0 ? (d.b.blackVap / d.b.vap) * 100 : 0}
                {@const bvapDelta = bvapB - bvapA}
                {@const mvapDelta = d.b.minorityVapPct - d.a.minorityVapPct}
                {@const ppA  = compactnessA.get(d.districtId)?.polsbyPopper ?? 0}
                {@const ppB  = compactnessB.get(d.matchedBId)?.polsbyPopper ?? 0}
                <tr class="border-b border-gray-100 hover:bg-gray-50 transition-colors">
                  <!-- District ID + renumbering badge -->
                  <td class="px-2 py-1.5 font-bold text-gray-800 whitespace-nowrap">
                    {d.districtId}
                    {#if d.isRenumbered}
                      <span class="ml-0.5 text-[9px] text-violet-600 font-bold align-top" title="Spatially matched to Plan B district {d.matchedBId}">→{d.matchedBId}</span>
                    {/if}
                  </td>
                  <!-- Population -->
                  <td class="px-1 py-1.5 text-right font-mono text-blue-700 tabular-nums">{fmtN(d.a.totalPop)}</td>
                  <td class="px-1 py-1.5 text-right font-mono tabular-nums {bPopClass(d.deltaPop)}">
                    {fmtN(d.b.totalPop)}{arrow(d.deltaPop, 50)}
                  </td>
                  <!-- Pop deviation from ideal (R script 7 equivalent) -->
                  <td class="px-1 py-1.5 text-right font-mono tabular-nums text-[10px] {Math.abs(d.popDeviationPct) > 0.05 ? 'text-red-600 font-semibold' : 'text-gray-400'}">
                    {d.popDeviationPct >= 0 ? '+' : ''}{(d.popDeviationPct * 100).toFixed(1)}%
                  </td>
                  <!-- Partisan lean -->
                  <td class="px-1 py-1.5 text-right font-mono tabular-nums {leanClass(d.a.partisanLean)}">{fmtLean(d.a.partisanLean)}</td>
                  <td class="px-1 py-1.5 text-right font-mono tabular-nums {leanClass(d.b.partisanLean)}">
                    {fmtLean(d.b.partisanLean)}{arrow(d.deltaPartisanLean)}
                  </td>
                  <!-- Partisan flip label (R script 7 equivalent) -->
                  <td class="px-1 py-1.5 text-[10px] whitespace-nowrap {d.partisanFlipLabel === 'Gained Dem' ? 'text-blue-700 font-semibold' : d.partisanFlipLabel === 'Lost Dem' ? 'text-red-600 font-semibold' : 'text-gray-300'}">
                    {d.partisanFlipLabel || '—'}
                  </td>
                  <!-- Black VAP % -->
                  <td class="px-1 py-1.5 text-right font-mono tabular-nums text-blue-700 {bvapA > 50 ? 'font-bold' : ''}">{bvapA.toFixed(1)}%</td>
                  <td class="px-1 py-1.5 text-right font-mono tabular-nums {bValClass(bvapB - bvapA)} {bvapB > 50 ? 'font-bold' : ''}">
                    {bvapB.toFixed(1)}%{arrow(bvapB - bvapA)}
                  </td>
                  <!-- BVAP change (R script 7 equivalent) -->
                  <td class="px-1 py-1.5 text-right font-mono tabular-nums whitespace-nowrap {bValClass(bvapDelta)}">
                    {bvapDelta >= 0 ? '+' : ''}{bvapDelta.toFixed(1)}pp
                    {#if d.bvapChangeLabel}
                      <div class="text-[9px] font-sans {d.bvapChangeLabel.includes('Gained') ? 'text-emerald-600' : 'text-red-600'}">{d.bvapChangeLabel}</div>
                    {/if}
                  </td>
                  <!-- MVAP change (R script 7 equivalent) -->
                  <td class="px-1 py-1.5 text-right font-mono tabular-nums whitespace-nowrap {bValClass(mvapDelta)}">
                    {mvapDelta >= 0 ? '+' : ''}{mvapDelta.toFixed(1)}pp
                    {#if d.mvapChangeLabel}
                      <div class="text-[9px] font-sans {d.mvapChangeLabel.includes('Gained') ? 'text-emerald-600' : 'text-red-600'}">{d.mvapChangeLabel}</div>
                    {/if}
                  </td>
                  <!-- Polsby-Popper -->
                  <td class="px-1 py-1.5 text-right font-mono tabular-nums text-blue-700">{ppA.toFixed(3)}</td>
                  <td class="px-1 py-1.5 text-right font-mono tabular-nums {bValClass(ppB - ppA, 0.01)}">{ppB.toFixed(3)}{arrow(ppB - ppA, 0.01)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/each}
    </div>
  </section>

  <!-- ── Scoring Rubric ── -->
  <ScoringRubric
    planA={rubricSummary(planA, sA, threshA)}
    planB={rubricSummary(planB, sB, threshB)}
    {fairnessA}
    {fairnessB}
    {threshA}
    {threshB}
    {compactnessA}
    {compactnessB}
    {countySplitsA}
    {countySplitsB}
    {deltas}
  />

  <!-- ── Methodology ── -->
  <section class="bg-gray-50 border border-gray-200 rounded-2xl px-5 py-4 text-xs text-gray-500 leading-relaxed">
    <p class="font-semibold text-gray-600 mb-1">Methodology &amp; Data Sources</p>
    <p>
      Census data: 2020 Decennial Census, PL 94-171 redistricting file.
      Population and VAP figures are from the GeoJSON feature properties as published by the Georgia General Assembly.
      Black VAP is read from the <code>pct_bvp</code> field (Black alone or in combination, the standard VRA measure) when available, falling back to <code>pct_bvap_al</code>.
      <strong>Polsby-Popper</strong> compactness: 4π·A/P² computed from geodesic area and perimeter using Turf.js.
      <strong>Convex hull ratio</strong>: feature area divided by convex hull area; higher values indicate fewer irregular notches.
      <strong>Efficiency gap</strong>: (wasted Dem votes − wasted Rep votes) / total votes, where wasted = losing votes + winning votes above bare majority.
      Partisan lean derived from the composite <em>partisan</em> field in the source GeoJSON (blend of 2018–2024 election cycles).
      County splits count counties with district lines crossing their boundaries.
      All scores are non-partisan and computed identically for both plans.
    </p>
  </section>

  <!-- Off-screen SVG maps rasterized to PNG by "Map PNGs" (not printed) -->
  <div class="fixed -left-[9999px] top-0 print:hidden" aria-hidden="true" bind:this={exportBox}>
    <SvgMap
      geojson={planA.geojson}
      metrics={planA.metrics}
      colorBy={exportColorBy}
      deltas={deltas}
      deltaMap={deltaMapA}
      width={EXPORT_W}
      height={EXPORT_H}
    />
    <SvgMap
      geojson={planB.geojson}
      metrics={planB.metrics}
      colorBy={exportColorBy}
      deltas={exportDeltasB}
      deltaMap={deltaMapB}
      width={EXPORT_W}
      height={EXPORT_H}
    />
  </div>
</div>

<style>
  @media print {
    :global(body) { background: white; }
    section { break-inside: avoid; }
  }
</style>
