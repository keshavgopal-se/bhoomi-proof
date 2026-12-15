import type { Redis } from 'ioredis';
import { AdKitWorker } from '../adkit/worker.js';
import { LocalDiskStorage, type AdKitStorage } from '../adkit/storage.js';
import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../db.js';
import { MockDigiLockerAdapter, type DigiLockerAdapter } from '../kyc/digilocker.js';
import type { Notifier } from '../notify.js';
import { LiveRazorpayClient, MockRazorpayClient, type RazorpayClient } from '../payments/razorpay.js';
import { loadVerificationKey, type VerificationKey } from '../tokens/verificationJwt.js';
import { KycService } from './kycService.js';
import { PassService } from './passService.js';
import { PlotService } from './plotService.js';
import { PublicService } from './publicService.js';

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void };

export interface Services {
  plots: PlotService;
  passes: PassService;
  kyc: KycService;
  publicPages: PublicService;
  adKitWorker: AdKitWorker;
  storage: AdKitStorage;
  razorpay: RazorpayClient;
  digilocker: DigiLockerAdapter;
  verificationKey: VerificationKey;
  /** Called by the ingestion worker after it seals a COMPLETE snapshot. */
  onSnapshotSealed(plotId: string): Promise<void>;
}

export interface ServiceDeps {
  config: AppConfig;
  db: Db;
  redis: Redis;
  clock: Clock;
  notifier: Notifier;
  log?: Log;
  razorpay?: RazorpayClient;
  digilocker?: DigiLockerAdapter;
  storage?: AdKitStorage;
}

export function razorpayFor(config: AppConfig): RazorpayClient {
  return config.razorpayMode === 'live'
    ? new LiveRazorpayClient(config.razorpayKeyId, config.razorpayKeySecret)
    : new MockRazorpayClient();
}

export async function createServices(d: ServiceDeps): Promise<Services> {
  const { config, db, redis, clock, notifier, log } = d;
  const verificationKey = await loadVerificationKey(config);
  const razorpay = d.razorpay ?? razorpayFor(config);
  const digilocker = d.digilocker ?? new MockDigiLockerAdapter();
  const storage = d.storage ?? new LocalDiskStorage(config.adKitStorageDir, config.cdnBaseUrl);
  const plots = new PlotService(db, redis, clock, config);
  const passes = new PassService({ db, clock, config, razorpay, verificationKey, notifier, plots, log });
  const onSnapshotSealed = async (plotId: string) => {
    try {
      await passes.reissueForPlot(plotId);
    } catch (err) {
      log?.error({ plot_id: plotId, err: String(err) }, 'pass reissue after snapshot failed');
    }
  };
  const kyc = new KycService(db, clock, config, plots, digilocker, onSnapshotSealed);
  const adKitWorker = new AdKitWorker({ db, clock, storage, passes, publicBaseUrl: config.publicBaseUrl, pollMs: config.workerPollMs, log });
  const publicPages = new PublicService(db, clock, config);
  return { plots, passes, kyc, publicPages, adKitWorker, storage, razorpay, digilocker, verificationKey, onSnapshotSealed };
}
