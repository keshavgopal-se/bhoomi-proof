/** State-Capability Registry (blueprint 2.1). */
export interface StateCapabilities {
  state_name?: string;
  revenue_records_enabled: boolean;
  cadastral_lock_enabled: boolean;
  isro_vedas_enabled: boolean;
  digilocker_owner_match_enabled: boolean;
  paid_listing_pass_enabled: boolean;
  banner_en?: string;
  banner_kn?: string;
}

export const STATE_CAPABILITIES: Record<'KA' | 'DEFAULT_OUTSIDE_KA', StateCapabilities> = {
  KA: {
    state_name: 'Karnataka',
    revenue_records_enabled: true,
    cadastral_lock_enabled: true,
    isro_vedas_enabled: true,
    digilocker_owner_match_enabled: true,
    paid_listing_pass_enabled: true,
  },
  DEFAULT_OUTSIDE_KA: {
    revenue_records_enabled: false,
    cadastral_lock_enabled: false,
    isro_vedas_enabled: true,
    digilocker_owner_match_enabled: false,
    paid_listing_pass_enabled: false,
    banner_en:
      'Official Revenue Record (RTC/EC) & Dishaank Boundary Lock is currently live only for Karnataka. You can still run ISRO Soil & Groundwater Analytics and GPS Area Measurement here.',
    banner_kn:
      'ಅಧಿಕೃತ ಕಂದಾಯ ದಾಖಲೆ (RTC/EC) ಮತ್ತು ದಿಶಾಂಕ್ ಗಡಿ ಪರಿಶೀಲನೆ ಪ್ರಸ್ತುತ ಕರ್ನಾಟಕಕ್ಕೆ ಮಾತ್ರ ಲಭ್ಯವಿದೆ. ನೀವು ಇಲ್ಲಿ ಇಸ್ರೋ ಮಣ್ಣು ಮತ್ತು ಅಂತರ್ಜಲ ವಿಶ್ಲೇಷಣೆ ಹಾಗೂ ಜಿಪಿಎಸ್ ಅಳತೆಯನ್ನು ಬಳಸಬಹುದು.',
  },
};

export function capabilitiesFor(stateCode: string | null): StateCapabilities {
  return stateCode === 'KA' ? STATE_CAPABILITIES.KA : STATE_CAPABILITIES.DEFAULT_OUTSIDE_KA;
}
