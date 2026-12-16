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
import { Msg91OtpProvider } from '../sms/msg91.js';
import { AuthService, MockOtpProvider, type OtpProvider } from './authService.js';
import { FieldpackService } from './fieldpackService.js';
import { ListingService } from './listingService.js';
import { MediaService } from './mediaService.js';
import { OfficialDocsService } from './officialDocsService.js';

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void };

function otpProviderFor(config: AppConfig): OtpProvider {
  return config.otpProvider === 'msg91'
    ? new Msg91OtpProvider({ authKey: config.msg91AuthKey, templateId: config.msg91TemplateId, otpVar: config.msg91OtpVar })
    : new MockOtpProvider(config.otpTestCode);
}

export interface Services {
  plots: PlotService;
  passes: PassService;
  kyc: KycService;
  publicPages: PublicService;
  auth: AuthService;
  officialDocs: OfficialDocsService;
  media: MediaService;
  listings: ListingService;
  fieldpacks: FieldpackService;
  /** Never served publicly: uploaded PDFs, photos, field packs. */
  privateStorage: AdKitStorage;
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
  otpProvider?: OtpProvider;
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
  const privateStorage = new LocalDiskStorage(config.privateStorageDir, 'private:');
  const auth = new AuthService(db, redis, clock, config, d.otpProvider ?? otpProviderFor(config));
  const officialDocs = new OfficialDocsService(db, clock, config, plots, privateStorage);
  const media = new MediaService(db, clock, plots, privateStorage);
  const listings = new ListingService(db, clock, plots, media, verificationKey, notifier);
  const fieldpacks = new FieldpackService(db, clock, config, plots, listings, privateStorage, verificationKey);
  return {
    plots, passes, kyc, publicPages, adKitWorker, storage, razorpay, digilocker, verificationKey, onSnapshotSealed,
    auth, officialDocs, media, listings, fieldpacks, privateStorage,
  };
}
