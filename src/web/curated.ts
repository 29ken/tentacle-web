/**
 * The curated library: pieces whose note timelines were generated AT BUILD TIME by the
 * original Python MusicXML parser (tools/build_catalog.py) and ship as static files.
 *
 * At runtime a curated piece is an ordinary LibraryScore whose two server round-trips
 * are replaced by same-origin static GETs:
 *   GET /library/{source}/{id}/notes   →  catalog/<id>.timeline.json
 *   GET <musicxml_url>                 →  catalog/<id>.musicxml
 * Everything downstream — the reader, the live grader, history — is unchanged.
 */
import type { LibraryScore, ScoreTimeline } from "../api/client.ts";
import catalog from "../catalog/index.json";

/** `LibraryScore.source` for a bundled piece. */
export const CURATED_SOURCE = "curated";

export interface CuratedPiece {
  id: string;
  title: string;
  composer?: string | null;
  instrument?: string | null;
  license?: string | null;
  tempo_bpm: number;
  beats_per_measure: number;
  pickup_beats: number;
  n_notes: number;
  n_measures?: number | null;
  has_double_stops?: boolean;
  /** Content hash of the timeline + notation (cache-busts a re-encoded piece). */
  rev: string;
  /** Test-only piece for the grading-comparison harness; absent from public builds. */
  fixture?: boolean;
}

export const CURATED_PIECES: readonly CuratedPiece[] = (catalog as { pieces: CuratedPiece[] }).pieces;

/** Same-origin URL of a bundled catalog file. BASE_URL keeps a sub-path deploy working. */
export function curatedAssetUrl(id: string, kind: "musicxml" | "timeline.json", rev?: string): string {
  const base = import.meta.env.BASE_URL ?? "/";
  return `${base}catalog/${encodeURIComponent(id)}.${kind}${rev ? `?v=${rev}` : ""}`;
}

export function isCuratedUrl(url: string): boolean {
  return url.startsWith(`${import.meta.env.BASE_URL ?? "/"}catalog/`);
}

export function curatedToScore(p: CuratedPiece): LibraryScore {
  return {
    uid: `${CURATED_SOURCE}:${p.id}`,
    source: CURATED_SOURCE,
    ext_id: p.id,
    title: p.title,
    composer: p.composer ?? null,
    instrument: p.instrument ?? null,
    is_solo: true,
    n_notes: p.n_notes,
    tempo_bpm: p.tempo_bpm,
    license: p.license ?? null,
    kind: "musicxml",
    musicxml_url: curatedAssetUrl(p.id, "musicxml", p.rev),
  };
}

export const CURATED_SCORES: readonly LibraryScore[] = CURATED_PIECES.map(curatedToScore);

const inFlight = new Map<string, Promise<ScoreTimeline>>();

/** The build-time timeline of a curated piece. Session-cached; the file itself is a
 *  static asset, so the browser's HTTP cache is the durable tier. */
export function fetchCuratedTimeline(id: string): Promise<ScoreTimeline> {
  const hit = inFlight.get(id);
  if (hit) return hit;
  const piece = CURATED_PIECES.find((p) => p.id === id);
  const pending = (async () => {
    if (!piece) throw new Error("That piece is not in this build's library.");
    const res = await fetch(curatedAssetUrl(id, "timeline.json", piece.rev));
    if (!res.ok) throw new Error(`Couldn't load that piece (${res.status}).`);
    return (await res.json()) as ScoreTimeline;
  })();
  inFlight.set(id, pending);
  pending.catch(() => inFlight.delete(id));
  return pending;
}
