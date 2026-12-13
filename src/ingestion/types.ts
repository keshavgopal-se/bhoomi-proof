export const SOURCES = ['DISHAANK', 'BHOOMI', 'KAVERI', 'ISRO_VEDAS'] as const;
export type SourceName = (typeof SOURCES)[number];

export type SourceStatus = 'QUEUED' | 'VERIFIED' | 'QUEUED_SERVER_BUSY' | 'NOT_FOUND' | 'FAILED';

export const SOURCE_STATUS_COLUMN: Record<SourceName, string> = {
  DISHAANK: 'dishaank_status',
  BHOOMI: 'bhoomi_status',
  KAVERI: 'kaveri_status',
  ISRO_VEDAS: 'isro_status',
};

/** What an adapter needs to know about the plot it is fetching records for. */
export interface PlotContext {
  plot_id: string;
  state_code: string;
  district: string;
  taluk: string;
  hobli: string;
  village: string;
  survey_number: string;
  hissa_number: string | null;
  official_geom_geojson: string | null;
}

/** An error from a government portal call. 5xx / timeouts are retryable; 4xx are final. */
export class GovtSourceError extends Error {
  constructor(
    public readonly source: SourceName,
    public readonly httpStatus: number | null,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }

  get retryable(): boolean {
    return this.httpStatus === null || this.httpStatus >= 500 || this.httpStatus === 429;
  }
}

export interface GovtSourceAdapter<T = unknown> {
  readonly source: SourceName;
  fetch(ctx: PlotContext, signal: AbortSignal): Promise<T>;
}
