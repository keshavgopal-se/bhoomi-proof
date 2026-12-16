import type { AdKitStorage } from '../adkit/storage.js';
import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../db.js';
import { ApiError } from '../errors.js';
import { buildFieldpack, PLOT_PACK_HALF_SIDE_M, type Bounds, type PackImagery } from '../fieldpack/build.js';
import { DEV_BASEMAP, imageryProviders, TileCache, type ImageryProvider } from '../fieldpack/imagery.js';
import type { VerificationKey } from '../tokens/verificationJwt.js';
import type { ListingService } from './listingService.js';
import type { Actor, PlotService } from './plotService.js';

/** Offline field packs (blueprint 10.2): one around a plot (2 km x 2 km) or a whole district's parcels. */
export class FieldpackService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: AppConfig,
    private readonly plots: PlotService,
    private readonly listings: ListingService,
    private readonly storage: AdKitStorage,
    private readonly key: VerificationKey,
  ) {}

  private tileCache?: TileCache;

  /** Every imagery source this deployment can use (licence flags decide offline / online use). */
  providers(): ImageryProvider[] {
    return imageryProviders({
      eoxCommercialLicense: this.config.eoxCommercialLicense,
      esriApiKey: this.config.esriApiKey,
      customUrl: this.config.fieldpackImageryUrl,
      customAttribution: this.config.fieldpackImageryAttribution,
    });
  }

  /** Imagery for offline packs. Refuses a source whose licence does not allow offline caching. */
  packImagery(): PackImagery {
    const id = this.config.fieldpackImageryProvider;
    if (!id || id === DEV_BASEMAP) return { provider: null };
    const p = this.providers().find((x) => x.id === id);
    if (!p) throw new Error(`FIELDPACK_IMAGERY_PROVIDER=${id} is not a known imagery source`);
    if (!p.offline) throw new Error(`FIELDPACK_IMAGERY_PROVIDER=${id}: its licence does not allow offline caching`);
    this.tileCache ??= new TileCache(this.config.tileCacheDir);
    return { provider: p, cache: this.tileCache };
  }

  /** Layers the app may stream while online (for the Map / Satellite switch). */
  onlineLayers() {
    const all = this.providers();
    return this.config.onlineMapLayers
      .map((id) => all.find((p) => p.id === id))
      .filter((p): p is ImageryProvider => !!p && p.online)
      .map((p) => ({ id: p.id, name: p.name, tiles: [p.url], max_zoom: p.maxZoom, attribution: p.attribution }));
  }

  private jwks() {
    return { keys: [this.key.publicJwk] };
  }

  /** Districts that have cadastral data (plus the user's own dev field-test parcels). */
  async districts(actor: Actor) {
    const { rows } = await this.db.query(
      `SELECT district, MIN(district_kn) AS district_kn, COUNT(*)::int AS parcels, BOOL_OR(is_dev_dynamic) AS dev_field_test
         FROM cadastral_parcels WHERE NOT is_dev_dynamic OR dev_owner_user_id = $1
        GROUP BY district ORDER BY district`,
      [actor.userId],
    );
    return rows;
  }

  private async save(kind: 'PLOT' | 'DISTRICT', actor: Actor, built: Awaited<ReturnType<typeof buildFieldpack>>, ids: { plotId?: string; district?: string }) {
    const key = `fieldpacks/${built.sha256}.fieldpack`;
    await this.storage.put(key, built.zip, 'application/zip');
    const { rows } = await this.db.query<{ fieldpack_id: string }>(
      `INSERT INTO fieldpacks (kind, plot_id, district, sha256, byte_size, storage_key, parcel_count, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING fieldpack_id`,
      [kind, ids.plotId ?? null, ids.district ?? null, built.sha256, built.zip.length, key, built.parcelCount, actor.userId, this.clock.now()],
    );
    const id = rows[0]!.fieldpack_id;
    return {
      fieldpack_id: id,
      kind,
      sha256: built.sha256,
      byte_size: built.zip.length,
      parcel_count: built.parcelCount,
      download_url: `/api/v1/fieldpacks/${id}/download`,
      manifest: built.manifest,
    };
  }

  /** POST /api/v1/plots/{plot_id}/fieldpack */
  async buildForPlot(actor: Actor, plotId: string) {
    await this.plots.loadOwnedPlot(actor, plotId);
    const b = (
      await this.db.query<{ w: number; s: number; e: number; n: number }>(
        `SELECT ST_XMin(b) AS w, ST_YMin(b) AS s, ST_XMax(b) AS e, ST_YMax(b) AS n FROM (
           SELECT ST_Transform(ST_Expand(ST_Transform(ST_Centroid(official_cadastral_geom), 32643), $2), 4326) AS b
             FROM plot_verifications WHERE plot_id = $1) q`,
        [plotId, PLOT_PACK_HALF_SIDE_M],
      )
    ).rows[0]!;
    const report = await this.listings.plotReport(actor, plotId, 'en');
    const reportKn = await this.listings.plotReport(actor, plotId, 'kn');
    const built = await buildFieldpack({
      db: this.db,
      kind: 'PLOT',
      bounds: [b.w, b.s, b.e, b.n] as Bounds,
      plotId,
      viewerUserId: actor.userId,
      signedReport: {
        preview: report.preview,
        verification_jwt: report.pass?.status === 'ACTIVE' ? report.pass.verification_jwt : null,
        short_code: report.pass?.short_code ?? null,
        snapshot_sha256: report.snapshot_sha256,
        report: { en: report, kn: { location: reportKn.location, boundary: reportKn.boundary, area_check: reportKn.area_check, disclaimer: reportKn.disclaimer, capture_label: reportKn.capture_label, non_govt_notice: reportKn.non_govt_notice } },
      },
      verificationKeys: this.jwks(),
      imagery: this.packImagery(),
      createdAt: this.clock.now(),
    });
    return this.save('PLOT', actor, built, { plotId });
  }

  /** POST /api/v1/fieldpacks/district - parcels for offline lookup before a capture (spatial query cache). */
  async buildForDistrict(actor: Actor, district: string) {
    const b = (
      await this.db.query<{ w: number | null; s: number; e: number; n: number }>(
        `SELECT ST_XMin(x) AS w, ST_YMin(x) AS s, ST_XMax(x) AS e, ST_YMax(x) AS n FROM (
           SELECT ST_Transform(ST_Expand(ST_Transform(ST_SetSRID(ST_Extent(geom), 4326), 32643), 300), 4326) AS x
             FROM cadastral_parcels WHERE district = $1 AND (NOT is_dev_dynamic OR dev_owner_user_id = $2)) q`,
        [district, actor.userId],
      )
    ).rows[0];
    if (!b || b.w === null) throw new ApiError(404, 'DISTRICT_NOT_FOUND', `No cadastral data for ${district}`);
    const built = await buildFieldpack({
      db: this.db,
      kind: 'DISTRICT',
      bounds: [b.w, b.s, b.e, b.n] as Bounds,
      district,
      viewerUserId: actor.userId,
      verificationKeys: this.jwks(),
      imagery: this.packImagery(),
      createdAt: this.clock.now(),
    });
    return this.save('DISTRICT', actor, built, { district });
  }

  /** GET /api/v1/fieldpacks/{id}/download */
  async download(actor: Actor, id: string): Promise<{ bytes: Buffer; sha256: string; name: string }> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(404, 'FIELDPACK_NOT_FOUND', 'Not found');
    const { rows } = await this.db.query(`SELECT * FROM fieldpacks WHERE fieldpack_id = $1`, [id]);
    const f = rows[0];
    if (!f || (f.kind === 'PLOT' && f.created_by !== actor.userId && actor.role !== 'ADMIN')) throw new ApiError(404, 'FIELDPACK_NOT_FOUND', 'Not found');
    const bytes = await this.storage.get(f.storage_key);
    if (!bytes) throw new ApiError(404, 'FIELDPACK_NOT_FOUND', 'Not found');
    const name = f.kind === 'PLOT' ? `plot-${String(f.plot_id).slice(0, 8)}.fieldpack` : `${String(f.district).replace(/[^A-Za-z0-9]+/g, '-')}.fieldpack`;
    return { bytes, sha256: f.sha256, name };
  }
}
