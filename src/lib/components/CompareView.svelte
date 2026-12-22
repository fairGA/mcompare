<script lang="ts">
  import { onMount } from 'svelte';
  import L from 'leaflet';
  import MapPane from './MapPane.svelte';
  import { dataUrl } from '../config/dataUrl';
  import { metricsFromGeoJsonProperties, buildDeltas, computeThresholds } from '../utils/spatialAnalysis';
  import type { DistrictMetrics, DistrictDelta } from '../types';

  interface CatalogEntry {
    id?: string;
    filename: string;
    label: string;
    chamber: 'senate' | 'house' | 'congress' | 'custom';
    year: number;
    enacted_year?: number;
    provenance: string;
    tags: string[];
    description?: string;
  }

  interface LoadedPlan {
    entry: CatalogEntry;
    geojson: GeoJSON.FeatureCollection;
    metrics: Map<string, DistrictMetrics>;
  }

  let catalog = $state<CatalogEntry[]>([]);
  let loadingFileA = $state<string | null>(null);
  let loadingFileB = $state<string | null>(null);
  let loadError = $state<string | null>(null);
  let planA = $state<LoadedPlan | null>(null);
  let planB = $state<LoadedPlan | null>(null);
  let colorBy = $state<'partisan' | 'minority_vap' | 'pop'>('partisan');

  // How Plan A districts are paired with Plan B districts.  Defaults to
  // Number matching so flips like "CD7 D→R" are visible even when the
  // geography moved wholesale.  Toggle below the map preview / in the header.
  let matchMode = $state<'number' | 'geography'>('number');

  const geoCache = new Map<string, GeoJSON.FeatureCollection>();
  let openSections = $state(new Set<string>(['congress', 'senate', 'house']));
  let browserCollapsed = $state(false);
  let userToggledBrowser = $state(false);

  // Auto-collapse the plan browser once both A and B are selected, so the maps
  // get more room. Only auto-collapse once — after that, respect the user's
  // manual toggle state until both plans are deselected.
  $effect(() => {
    if (planA && planB && !userToggledBrowser) {
      browserCollapsed = true;
    }
    if (!planA || !planB) {
      // Reset auto-collapse tracking when the pair is broken up
      userToggledBrowser = false;
      browserCollapsed = false;
    }
  });

  function toggleBrowser() {
    browserCollapsed = !browserCollapsed;
    userToggledBrowser = true;
  }

  let previewCollapsed = $state(false);

  let mapA: L.Map | null = null;
  let mapB: L.Map | null = null;
  let syncing = false;

  let previewHoverA = $state<string | null>(null);
  let previewHoverB = $state<string | null>(null);
  const previewHlA = $derived(
    previewHoverA ?? (previewHoverB ? (deltas.find((d: any) => d.matchedBId === previewHoverB)?.districtId ?? null) : null)
  );
  const previewHlB = $derived(
    previewHoverA ? (deltas.find((d: any) => d.districtId === previewHoverA)?.matchedBId ?? null) : previewHoverB
  );

  function toggleSection(id: string) {
    const next = new Set(openSections);
    next.has(id) ? next.delete(id) : next.add(id);
    openSections = next;
  }

  function onMapAReady(map: L.Map) {
    mapA = map;
    if (mapB) { bindSync(mapA, mapB); bindSync(mapB, mapA); }
  }
  function onMapBReady(map: L.Map) {
    mapB = map;
    if (mapA) { bindSync(mapA, mapB); bindSync(mapB, mapA); }
  }
  function bindSync(src: L.Map, tgt: L.Map) {
    src.on('move', () => {
      if (syncing) return;
      syncing = true;
      tgt.setView(src.getCenter(), src.getZoom(), { animate: false });
      syncing = false;
    });
  }

  async function loadPlan(entry: CatalogEntry): Promise<LoadedPlan> {
    let geojson = geoCache.get(entry.filename);
    if (!geojson) {
      const resp = await fetch(dataUrl(entry.filename));
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      geojson = await resp.json() as GeoJSON.FeatureCollection;
      geoCache.set(entry.filename, geojson);
    }
    return { entry, geojson, metrics: metricsFromGeoJsonProperties(geojson) };
  }

  async function selectPlan(entry: CatalogEntry) {
    // Block double-loading the same file
    if (loadingFileA === entry.filename || loadingFileB === entry.filename) return;

    // Deselect if already selected
    if (planA?.entry.filename === entry.filename) {
      planA = planB;
      planB = null;
      loadError = null;
      return;
    }
    if (planB?.entry.filename === entry.filename) {
      planB = null;
      loadError = null;
      return;
    }

    // Chamber restriction: Plan B must match Plan A's chamber
    const chamberA = planA?.entry.chamber ?? catalog.find(e => e.filename === loadingFileA)?.chamber;
    if (chamberA && entry.chamber !== chamberA) {
      loadError = `Chamber mismatch: cannot compare a ${chamberLabels[chamberA]} plan with a ${chamberLabels[entry.chamber]} plan. Select another ${chamberLabels[chamberA]} plan, or deselect Plan A first.`;
      return;
    }

    loadError = null;

    // Determine slot BEFORE the async fetch to avoid race conditions
    const isSlotA = !planA && !loadingFileA;
    if (isSlotA) loadingFileA = entry.filename;
    else loadingFileB = entry.filename;

    try {
      const loaded = await loadPlan(entry);
      if (isSlotA) planA = loaded;
      else planB = loaded;
    } catch (e) {
      loadError = `Failed to load "${entry.label}": ${e instanceof Error ? e.message : String(e)}`;
    }
    if (isSlotA) loadingFileA = null;
    else loadingFileB = null;
  }

  const grouped = $derived({
    congress: catalog.filter(e => e.chamber === 'congress'),
    senate: catalog.filter(e => e.chamber === 'senate'),
    house: catalog.filter(e => e.chamber === 'house'),
    custom: catalog.filter(e => e.chamber === 'custom'),
  });



  const deltas = $derived(
    planA && planB
      ? buildDeltas(planA.geojson, planA.metrics, planB.geojson, planB.metrics, matchMode)
      : []
  );

  // DistrictId-side delta lookups for the two Leaflet maps.
  // deltaMapA keys by Plan A district id; deltaMapB by matched Plan B id.
  const deltaMapA = $derived(new Map(deltas.map(d => [d.districtId, d])));
  const deltaMapB = $derived(new Map(deltas.map(d => [d.matchedBId, d])));

  function planStats(p: LoadedPlan) {
    const ms = [...p.metrics.values()];
    const n = ms.length;
    if (!n) return null;
    const pops = ms.map(m => m.totalPop);
    const total = pops.reduce((s, v) => s + v, 0);
    const ideal = total / n;
    const maxDev = Math.max(...pops.map(p => ideal > 0 ? Math.abs(p - ideal) / ideal : 0)) * 100;
    const thresh = computeThresholds(ms);
    return {
      n, ideal, maxDev,
      mmDistricts: thresh.mvapMaj,
      bvapMaj: thresh.bvapMaj,
      demSeats: thresh.demDistricts,
      repSeats: thresh.repDistricts,
      competitive: thresh.competitive
    };
  }

  const statsA = $derived(planA ? planStats(planA) : null);
  const statsB = $derived(planB ? planStats(planB) : null);

  onMount(async () => {
    try {
      const resp = await fetch(`${import.meta.env.BASE_URL}data-catalog.json`);
      catalog = await resp.json();
    } catch {
      loadError = 'Could not load plan catalog.';
    }
  });

  const chamberLabels: Record<string, string> = {
    congress: 'US Congress', senate: 'State Senate', house: 'State House', custom: 'Geography',
  };
  const chamberHeaderColor: Record<string, string> = {
    congress: 'text-purple-600', senate: 'text-blue-600', house: 'text-green-600', custom: 'text-gray-500',
  };
</script>

<div class="flex h-full overflow-hidden print:block print:h-auto print:overflow-visible">
  <!-- ─── Sidebar (collapsed rail) ─── -->
  {#if browserCollapsed}
    <aside class="w-12 flex-shrink-0 bg-white border-r border-gray-200 flex flex-col items-center py-3 select-none print:hidden">
      <button
        class="w-8 h-8 rounded-md hover:bg-gray-100 flex items-center justify-center text-gray-500"
        onclick={toggleBrowser}
        title="Show plan browser"
        aria-label="Show plan browser"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
          <path fill-rule="evenodd" d="M3 5a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm0 5a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm0 5a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1z" clip-rule="evenodd" />
        </svg>
      </button>
      <div class="mt-3 flex flex-col items-center gap-2">
        {#if planA}
          <span class="w-6 h-6 rounded-full bg-blue-600 flex items-center justify-center text-white text-[10px] font-bold" title={planA.entry.label}>A</span>
        {/if}
        {#if planB}
          <span class="w-6 h-6 rounded-full bg-amber-500 flex items-center justify-center text-white text-[10px] font-bold" title={planB.entry.label}>B</span>
        {/if}
      </div>
    </aside>
  {:else}
  <!-- ─── Sidebar ─── -->
  <aside class="w-72 flex-shrink-0 bg-white border-r border-gray-200 flex flex-col overflow-hidden select-none print:hidden">
    <div class="px-4 py-3 border-b border-gray-100 bg-gray-50 flex items-start gap-2">
      <div class="flex-1 min-w-0">
        <h2 class="text-sm font-semibold text-gray-700">Plan Browser</h2>
        <p class="text-xs text-gray-400 mt-0.5 leading-tight">
          1st click = baseline <span class="font-bold text-blue-600">A</span>.
          Click a <em>different</em> plan = comparison <span class="font-bold text-amber-500">B</span>.
        </p>
      </div>
      <button
        class="shrink-0 w-6 h-6 rounded-md hover:bg-gray-100 flex items-center justify-center text-gray-400 hover:text-gray-600"
        onclick={toggleBrowser}
        title="Collapse plan browser"
        aria-label="Collapse plan browser"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
          <path fill-rule="evenodd" d="M12.707 5.293a1 1 0 010 1.414L9.414 10l3.293 3.293a1 1 0 01-1.414 1.414l-4-4a1 1 0 010-1.414l4-4a1 1 0 011.414 0z" clip-rule="evenodd" />
        </svg>
      </button>
    </div>

    <div class="flex-1 overflow-y-auto">
      {#each (['congress', 'senate', 'house', 'custom'] as const) as chamber}
        {#if grouped[chamber].length > 0}
          <button
            class="w-full flex items-center justify-between px-4 py-2 text-[11px] font-bold uppercase tracking-wider hover:bg-gray-50 transition-colors {chamberHeaderColor[chamber]}"
            onclick={() => toggleSection(chamber)}
          >
            <span>{chamberLabels[chamber]}</span>
            <span class="text-gray-300 text-sm">{openSections.has(chamber) ? '▾' : '▸'}</span>
          </button>

          {#if openSections.has(chamber)}
            {#each grouped[chamber] as entry (entry.filename)}
              {@const isA = planA?.entry.filename === entry.filename}
              {@const isB = planB?.entry.filename === entry.filename}
              {@const isLoading = loadingFileA === entry.filename || loadingFileB === entry.filename}
              {@const isLocked = !!planA && !isA && !isB && entry.chamber !== planA.entry.chamber}
              <button
                class="w-full text-left px-3 py-2.5 flex items-start gap-2.5 transition-colors
                  {isA ? 'bg-blue-50 border-l-2 border-blue-500' : isB ? 'bg-amber-50 border-l-2 border-amber-400' : isLocked ? 'border-l-2 border-transparent opacity-35 cursor-not-allowed' : 'border-l-2 border-transparent hover:bg-gray-50 hover:border-gray-200'}"
                onclick={() => selectPlan(entry)}
                disabled={isLoading || isLocked}
                title={isLocked ? `Only ${chamberLabels[planA!.entry.chamber]} plans can be compared` : undefined}
              >
                <span class="shrink-0 mt-0.5 w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold
                  {isA ? 'bg-blue-600 text-white' : isB ? 'bg-amber-500 text-white' : 'bg-gray-100 text-gray-400'}">
                  {isA ? 'A' : isB ? 'B' : ''}
                </span>
                <div class="min-w-0 flex-1">
                  <p class="text-xs leading-snug break-words {isA || isB ? 'font-semibold text-gray-900' : 'text-gray-700'}">{entry.label}</p>
                  <div class="flex items-center gap-1 mt-0.5 flex-wrap">
                    <span class="text-[10px] text-gray-400">
                      {entry.enacted_year ? `enacted ${entry.enacted_year}` : entry.year}
                      {#if entry.tags.includes('2024-update')}
                        <span class="text-gray-300">·</span> data: {entry.year}
                      {/if}
                    </span>
                    {#if entry.tags.includes('enacted')}
                      <span class="text-[10px] bg-emerald-100 text-emerald-700 px-1 rounded-sm font-medium">enacted</span>
                    {/if}
                    {#if entry.tags.includes('remedy')}
                      <span class="text-[10px] bg-orange-100 text-orange-700 px-1 rounded-sm font-medium">remedy</span>
                    {/if}
                    {#if entry.tags.includes('proposed')}
                      <span class="text-[10px] bg-sky-100 text-sky-700 px-1 rounded-sm font-medium">proposed</span>
                    {/if}
                  </div>
                </div>
                {#if isLoading}
                  <span class="shrink-0 text-[10px] text-gray-400 italic mt-1">loading…</span>
                {/if}
              </button>
            {/each}
          {/if}
        {/if}
      {/each}
    </div>

    <!-- Error message in sidebar (visible where the user is clicking) -->
    {#if loadError}
      <div class="mx-3 mb-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-xs text-red-700 leading-snug">
        {loadError}
      </div>
    {/if}

    <!-- Legend -->
    <div class="px-4 py-3 border-t border-gray-100 bg-gray-50 space-y-1.5">
      <div class="flex items-center gap-2 text-xs text-gray-500">
        <span class="w-5 h-5 rounded-full bg-blue-600 flex items-center justify-center text-white text-[10px] font-bold shrink-0">A</span>
        Baseline (left map)
      </div>
      <div class="flex items-center gap-2 text-xs text-gray-500">
        <span class="w-5 h-5 rounded-full bg-amber-500 flex items-center justify-center text-white text-[10px] font-bold shrink-0">B</span>
        Comparison (right map)
      </div>
      <p class="text-[10px] text-gray-400">Click <strong>A</strong> to deselect. Click <strong>B</strong> to remove comparison.</p>
    </div>
  </aside>
  {/if}

  <!-- ─── Main content ─── -->
  <main class="flex-1 overflow-y-auto bg-gray-50 print:overflow-visible print:h-auto print:w-full relative">

    <!-- Selection header bar -->
    <div class="sticky top-0 z-10 bg-white border-b border-gray-200 px-6 py-3 flex items-center gap-4 flex-wrap shadow-sm print:hidden">
      <div class="flex items-center gap-2.5 min-w-0">
        <span class="w-6 h-6 rounded-full bg-blue-600 flex items-center justify-center text-white text-xs font-bold shrink-0">A</span>
        <div class="min-w-0">
          <p class="text-[10px] text-gray-400 uppercase tracking-wide">Baseline</p>
          <p class="text-sm font-semibold leading-snug {planA ? 'text-gray-900' : 'text-gray-400'} max-w-xs">
            {planA?.entry.label ?? 'Select a plan in the sidebar →'}
          </p>
        </div>
      </div>

      {#if planA}
        <div class="text-gray-300 font-light text-lg">vs</div>
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-6 h-6 rounded-full bg-amber-500 flex items-center justify-center text-white text-xs font-bold shrink-0">B</span>
          <div class="min-w-0">
            <p class="text-[10px] text-gray-400 uppercase tracking-wide">Comparison</p>
            <p class="text-sm font-semibold leading-snug {planB ? 'text-gray-900' : 'text-gray-400'} max-w-xs">
              {planB?.entry.label ?? 'Select a second plan →'}
            </p>
          </div>
        </div>
      {/if}

      {#if planA && planB}
        <div class="flex flex-col items-end gap-0.5 ml-auto" title="How Plan A districts are paired with Plan B districts for change reporting">
          <div class="flex items-center gap-2">
            <span class="text-[10px] uppercase tracking-wide text-gray-400 font-bold">Match by</span>
            <div class="flex rounded-lg border border-gray-200 overflow-hidden">
              <button
                onclick={() => (matchMode = 'number')}
                class={`px-2.5 py-1 text-[11px] font-semibold transition-colors ${matchMode === 'number' ? 'bg-blue-600 text-white' : 'text-gray-500 hover:bg-gray-100'}`}
              >
                Number
              </button>
              <button
                onclick={() => (matchMode = 'geography')}
                class={`px-2.5 py-1 text-[11px] font-semibold transition-colors border-l border-gray-200 ${matchMode === 'geography' ? 'bg-blue-600 text-white' : 'text-gray-500 hover:bg-gray-100'}`}
              >
                Geography
              </button>
            </div>
          </div>
          <p class="text-[9px] text-gray-400 max-w-[260px] text-right leading-tight hidden md:block">
            {matchMode === 'number'
              ? 'Pairs by district number — surfaces flips like CD7 D→R even when the geography moved.'
              : 'Pairs by geographic location — good for renumbered plans, but can mask flips.'}
          </p>
        </div>
      {/if}
    </div>


    <!-- Empty state -->
    {#if !planA && !planB}
      <div class="flex flex-col items-center justify-center h-[65vh] text-center text-gray-400 px-8">
        <div class="text-7xl mb-5 opacity-15">⇐</div>
        <p class="text-xl font-semibold text-gray-500 mb-2">Select plans from the sidebar</p>
        <p class="text-sm max-w-xs">
          Choose a <strong class="text-blue-600">baseline (A)</strong> then a
          <strong class="text-amber-500">comparison (B)</strong> and click
          to compare them.
        </p>
      </div>

    {:else}
      <div class="p-6 space-y-5">

        <!-- Quick maps preview -->
        <div class="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
          <div class="flex items-center justify-between px-4 py-2 border-b border-gray-100 bg-gray-50">
            <div class="flex items-center gap-2">
              <button
                onclick={() => (previewCollapsed = !previewCollapsed)}
                class="w-5 h-5 rounded-md hover:bg-gray-200 flex items-center justify-center text-gray-500"
                title={previewCollapsed ? 'Show map preview' : 'Hide map preview'}
                aria-label={previewCollapsed ? 'Show map preview' : 'Hide map preview'}
              >
                <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 transition-transform {previewCollapsed ? '-rotate-90' : ''}" viewBox="0 0 20 20" fill="currentColor">
                  <path fill-rule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clip-rule="evenodd" />
                </svg>
              </button>
              <span class="text-xs font-medium text-gray-500">Map Preview</span>
            </div>
            {#if !previewCollapsed}
              <div class="flex gap-1">
                {#each [['partisan','Partisan'], ['minority_vap','Minority VAP'], ['pop','Population']] as [val, lbl]}
                  <button
                    onclick={() => (colorBy = val as 'partisan' | 'minority_vap' | 'pop')}
                    class="px-2.5 py-1 rounded-lg text-xs font-medium transition-colors
                      {colorBy === val ? 'bg-blue-600 text-white' : 'text-gray-500 hover:bg-gray-100 border border-gray-200'}"
                  >
                    {lbl}
                  </button>
                {/each}
              </div>
            {/if}
          </div>
          {#if !previewCollapsed}
          <div class="grid grid-cols-2" style="height: max(460px, calc(100vh - 300px));">
            <div class="border-r border-gray-200 h-full">
              {#key planA?.entry.filename}
                <MapPane
                  geojson={planA?.geojson ?? null}
                  metrics={planA?.metrics ?? null}
                  {colorBy}
                  label={planA?.entry.label ?? 'Plan A'}
                  side="A"
                  deltaMap={deltaMapA}
                  onMapReady={onMapAReady}
                  onHover={(id) => (previewHoverA = id)}
                  highlightedId={previewHlA}
                />
              {/key}
            </div>
            <div class="h-full">
              {#key planB?.entry.filename}
                <MapPane
                  geojson={planB?.geojson ?? null}
                  metrics={planB?.metrics ?? null}
                  {colorBy}
                  label={planB?.entry.label ?? 'Plan B'}
                  side="B"
                  deltaMap={deltaMapB}
                  onMapReady={onMapBReady}
                  onHover={(id) => (previewHoverB = id)}
                  highlightedId={previewHlB}
                />
              {/key}
            </div>
          </div>
          {#if planA?.entry.description || planB?.entry.description}
            <div class="grid grid-cols-2 border-t border-gray-100 bg-gray-50">
              <div class="border-r border-gray-100 px-3 py-2">
                {#if planA?.entry.description}
                  <p class="text-[11px] leading-snug text-gray-600"><span class="font-semibold text-blue-700">A:</span> {planA.entry.description}</p>
                {/if}
              </div>
              <div class="px-3 py-2">
                {#if planB?.entry.description}
                  <p class="text-[11px] leading-snug text-gray-600"><span class="font-semibold text-amber-600">B:</span> {planB.entry.description}</p>
                {/if}
              </div>
            </div>
          {/if}
          {/if}
        </div>

        <!-- Quick comparison cards — only shown when both plans selected -->
        {#if planA && planB && statsA && statsB}
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div class="bg-white rounded-xl border border-gray-200 p-4 text-center">
              <p class="text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-1">Districts</p>
              <p class="text-2xl font-black text-gray-700">{statsA.n}</p>
            </div>
            <div class="bg-white rounded-xl border border-gray-200 p-4">
              <p class="text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-1">Competitive (46.5–53.5%)</p>
              <div class="flex justify-around">
                <div class="text-center">
                  <p class="text-[9px] text-blue-500 font-bold">A</p>
                  <p class="text-xl font-black text-blue-700">{statsA.competitive}</p>
                </div>
                <div class="text-center">
                  <p class="text-[9px] text-amber-500 font-bold">B</p>
                  <p class="text-xl font-black {statsB.competitive !== statsA.competitive ? 'text-amber-600' : 'text-gray-500'}">{statsB.competitive}</p>
                </div>
              </div>
            </div>
            <div class="bg-white rounded-xl border border-gray-200 p-4">
              <p class="text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-1">Majority-Minority</p>
              <div class="flex justify-around">
                <div class="text-center">
                  <p class="text-[9px] text-blue-500 font-bold">A</p>
                  <p class="text-xl font-black text-blue-700">{statsA.mmDistricts}</p>
                </div>
                <div class="text-center">
                  <p class="text-[9px] text-amber-500 font-bold">B</p>
                  <p class="text-xl font-black {statsB.mmDistricts > statsA.mmDistricts ? 'text-emerald-600' : statsB.mmDistricts < statsA.mmDistricts ? 'text-red-500' : 'text-amber-600'}">{statsB.mmDistricts}</p>
                </div>
              </div>
            </div>
            <div class="bg-white rounded-xl border border-gray-200 p-4">
              <p class="text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-1">Dem / Rep Seats</p>
              <div class="flex justify-around">
                <div class="text-center">
                  <p class="text-[9px] text-blue-500 font-bold">A</p>
                  <p class="text-sm font-black text-blue-700">{statsA.demSeats}D&nbsp;{statsA.repSeats}R</p>
                </div>
                <div class="text-center">
                  <p class="text-[9px] text-amber-500 font-bold">B</p>
                  <p class="text-sm font-black text-amber-600">{statsB.demSeats}D&nbsp;{statsB.repSeats}R</p>
                </div>
              </div>
            </div>
            <div class="bg-white rounded-xl border border-gray-200 p-4">
              <p class="text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-1">Max Pop Deviation</p>
              <div class="flex justify-around">
                <div class="text-center">
                  <p class="text-[9px] text-blue-500 font-bold">A</p>
                  <p class="text-lg font-black text-blue-700">{statsA.maxDev.toFixed(1)}%</p>
                </div>
                <div class="text-center">
                  <p class="text-[9px] text-amber-500 font-bold">B</p>
                  <p class="text-lg font-black {statsB.maxDev < statsA.maxDev ? 'text-emerald-600' : 'text-amber-600'}">{statsB.maxDev.toFixed(1)}%</p>
                </div>
              </div>
            </div>
          </div>
        {/if}

      </div>
    {/if}
  </main>
</div>
