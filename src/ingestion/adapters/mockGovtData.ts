/**
 * MOCK government portal records for the synthetic Kollegal test village (seeds/002).
 * All names, numbers and entries are fictitious test fixtures, shaped like the
 * API Setu `landrecordskar` RTC (Pahani) and Kaveri 2.0 EC responses.
 */

export interface MockKhatedar {
  name_kn: string;
  name_en: string;
  khata_no: string;
  share_extent: string;
}

export interface MockRtc {
  village: string;
  survey_number: string;
  hissa_number: string | null;
  extent_acre_gunta: string; // "A-GG"
  /** Total extent of the parent survey across all hissas (used when the hissa is un-phodied). */
  survey_total_extent_acre_gunta: string;
  land_class: 'AGRICULTURAL' | 'NA_CONVERTED';
  land_class_kn: string;
  khatedars: MockKhatedar[];
  mutation_numbers: string[];
  /** Hissa numbers recorded on the RTC for this survey (several => joint / split holding). */
  survey_hissa_entries: string[];
  col9_rights_liabilities: string; // ಹಕ್ಕು ಮತ್ತು ಋಣಗಳು
  col11_other_details: string; // ಇತರೆ ವಿವರಗಳು
}

export interface MockEcTransaction {
  doc_no: string;
  registered_on: string;
  nature: string;
  nature_kn: string;
  status: 'ACTIVE' | 'RELEASED' | 'COMPLETED';
}

const CLEAN_COL9 = 'ಯಾವುದೇ ಋಣ ದಾಖಲಾಗಿಲ್ಲ (No liabilities recorded)';
const CLEAN_COL11 = 'ಖುಷ್ಕಿ ಜಮೀನು, ಬೆಳೆ: ರಾಗಿ';

type RtcInput = Omit<MockRtc, 'village' | 'land_class' | 'land_class_kn' | 'survey_total_extent_acre_gunta'> &
  Partial<MockRtc>;
const rtc = (r: RtcInput): MockRtc => ({
  village: 'Kollegal',
  land_class: 'AGRICULTURAL',
  land_class_kn: 'ಖುಷ್ಕಿ (ಕೃಷಿ)',
  survey_total_extent_acre_gunta: r.extent_acre_gunta,
  ...r,
});

export const MOCK_RTC: MockRtc[] = [
  rtc({
    survey_number: '483',
    hissa_number: '1',
    extent_acre_gunta: '1-39',
    khatedars: [{ name_kn: 'ರಾಮಯ್ಯ ಬಿನ್ ಕೆಂಪಯ್ಯ', name_en: 'Ramaiah bin Kempaiah', khata_no: '211', share_extent: '1-39' }],
    mutation_numbers: ['MR 18/2011-12'],
    survey_hissa_entries: ['1', '2'],
    col9_rights_liabilities: CLEAN_COL9,
    col11_other_details: CLEAN_COL11,
  }),
  rtc({
    survey_number: '483',
    hissa_number: '2',
    extent_acre_gunta: '1-39',
    khatedars: [
      { name_kn: 'ಮಂಜುನಾಥ ಬಿನ್ ಸಿದ್ದಪ್ಪ', name_en: 'Manjunatha bin Siddappa', khata_no: '212', share_extent: '1-39' },
    ],
    mutation_numbers: ['MR 18/2011-12', 'MR 07/2019-20'],
    survey_hissa_entries: ['1', '2'],
    col9_rights_liabilities: CLEAN_COL9,
    col11_other_details: CLEAN_COL11,
  }),
  rtc({
    survey_number: '484',
    hissa_number: null,
    extent_acre_gunta: '2-15',
    khatedars: [{ name_kn: 'ಲಕ್ಷ್ಮಮ್ಮ ಕೋಂ ನಂಜಪ್ಪ', name_en: 'Lakshmamma w/o Nanjappa', khata_no: '305', share_extent: '2-15' }],
    mutation_numbers: ['MR 33/2015-16'],
    survey_hissa_entries: [],
    col9_rights_liabilities: CLEAN_COL9,
    col11_other_details: 'ಬೆಳೆ: ತೆಂಗು',
  }),
  rtc({
    // RTC extent ~15% larger than the Dishaank polygon -> AREA_VARIANCE_NOTED (warning, pass allowed).
    survey_number: '485',
    hissa_number: null,
    extent_acre_gunta: '5-00',
    khatedars: [{ name_kn: 'ಶಿವಣ್ಣ ಬಿನ್ ಮಾದಯ್ಯ', name_en: 'Shivanna bin Madaiah', khata_no: '318', share_extent: '5-00' }],
    mutation_numbers: ['MR 02/2009-10'],
    survey_hissa_entries: [],
    col9_rights_liabilities: CLEAN_COL9,
    col11_other_details: CLEAN_COL11,
  }),
  rtc({
    // RTC says 2-00 (8094 m²) but the Dishaank polygon is 6400 m² -> ~21% -> MISMATCH, pass blocked.
    survey_number: '486',
    hissa_number: null,
    extent_acre_gunta: '2-00',
    khatedars: [{ name_kn: 'ನಾಗರಾಜು ಬಿನ್ ಕರಿಯಪ್ಪ', name_en: 'Nagaraju bin Kariyappa', khata_no: '321', share_extent: '2-00' }],
    mutation_numbers: ['MR 09/2013-14'],
    survey_hissa_entries: [],
    col9_rights_liabilities: CLEAN_COL9,
    col11_other_details: CLEAN_COL11,
  }),
  rtc({
    // Joint family holding: RTC lists Hissa 1/2/3 but Dishaank has only the parent polygon.
    survey_number: '512',
    hissa_number: '2',
    extent_acre_gunta: '1-07',
    survey_total_extent_acre_gunta: '3-22',
    khatedars: [
      { name_kn: 'ಬಸವರಾಜು ಬಿನ್ ಚನ್ನಬಸಪ್ಪ', name_en: 'Basavaraju bin Channabasappa', khata_no: '402', share_extent: '1-07' },
      { name_kn: 'ಮಹದೇವಪ್ಪ ಬಿನ್ ಚನ್ನಬಸಪ್ಪ', name_en: 'Mahadevappa bin Channabasappa', khata_no: '402', share_extent: '1-07' },
      { name_kn: 'ಗೌರಮ್ಮ ಕೋಂ ಚನ್ನಬಸಪ್ಪ', name_en: 'Gowramma w/o Channabasappa', khata_no: '402', share_extent: '1-08' },
    ],
    mutation_numbers: ['MR 11/2021-22 (ಪೌತಿ ಖಾತೆ / succession)'],
    survey_hissa_entries: ['1', '2', '3'],
    col9_rights_liabilities: CLEAN_COL9,
    col11_other_details: 'ಹಿಸ್ಸಾ ಪೋಡಿ ಬಾಕಿ ಇದೆ (11E sketch pending)',
  }),
  rtc({
    survey_number: '512',
    hissa_number: null,
    extent_acre_gunta: '3-22',
    khatedars: [
      { name_kn: 'ಬಸವರಾಜು ಬಿನ್ ಚನ್ನಬಸಪ್ಪ', name_en: 'Basavaraju bin Channabasappa', khata_no: '402', share_extent: '1-07' },
      { name_kn: 'ಮಹದೇವಪ್ಪ ಬಿನ್ ಚನ್ನಬಸಪ್ಪ', name_en: 'Mahadevappa bin Channabasappa', khata_no: '402', share_extent: '1-07' },
      { name_kn: 'ಗೌರಮ್ಮ ಕೋಂ ಚನ್ನಬಸಪ್ಪ', name_en: 'Gowramma w/o Channabasappa', khata_no: '402', share_extent: '1-08' },
    ],
    mutation_numbers: ['MR 11/2021-22 (ಪೌತಿ ಖಾತೆ / succession)'],
    survey_hissa_entries: ['1', '2', '3'],
    col9_rights_liabilities: CLEAN_COL9,
    col11_other_details: 'ಹಿಸ್ಸಾ ಪೋಡಿ ಬಾಕಿ ಇದೆ (11E sketch pending)',
  }),
  rtc({
    // Darkhast grant with PTCL non-alienation -> HIGH_RISK_GRANT
    survey_number: '601',
    hissa_number: null,
    extent_acre_gunta: '2-09',
    khatedars: [{ name_kn: 'ಚಿಕ್ಕಮಾದ ಬಿನ್ ಮಾರಯ್ಯ', name_en: 'Chikkamada bin Maraiah', khata_no: '510', share_extent: '2-09' }],
    mutation_numbers: ['MR 04/1984-85'],
    survey_hissa_entries: [],
    col9_rights_liabilities: 'ದರ್ಖಾಸ್ತು ಮಂಜೂರಾತಿ ಸಂಖ್ಯೆ LND/DKT/112/1984; ಪರಭಾರೆ ನಿಷೇಧ (PTCL ಕಾಯ್ದೆ 1978 ಅನ್ವಯ)',
    col11_other_details: 'ಸಾಗುವಳಿ ಚೀಟಿ ನೀಡಲಾಗಿದೆ',
  }),
  rtc({
    // Bank loan + civil suit stay -> ACTIVE_LIEN_OR_STAY
    survey_number: '602',
    hissa_number: null,
    extent_acre_gunta: '2-09',
    khatedars: [{ name_kn: 'ಪುಟ್ಟಸ್ವಾಮಿ ಬಿನ್ ಬೋರಯ್ಯ', name_en: 'Puttaswamy bin Boraiah', khata_no: '511', share_extent: '2-09' }],
    mutation_numbers: ['MR 21/2017-18'],
    survey_hissa_entries: [],
    col9_rights_liabilities: 'ಕೆನರಾ ಬ್ಯಾಂಕ್ ಸಾಲ ₹4,50,000 (ಬೆಳೆ ಸಾಲ) ದಿನಾಂಕ 12-03-2022',
    col11_other_details: 'O.S. No. 145/2023 ಮಾನ್ಯ ಸಿವಿಲ್ ನ್ಯಾಯಾಲಯ, ಕೊಳ್ಳೇಗಾಲ — ತಡೆಯಾಜ್ಞೆ ಜಾರಿಯಲ್ಲಿದೆ',
  }),
];

export function findMockRtc(village: string, survey: string, hissa: string | null): MockRtc | undefined {
  return (
    MOCK_RTC.find((r) => r.village === village && r.survey_number === survey && r.hissa_number === hissa) ??
    // A hissa that is not on the RTC falls back to the parent survey record, if any.
    (hissa ? MOCK_RTC.find((r) => r.village === village && r.survey_number === survey && r.hissa_number === null) : undefined)
  );
}

export const MOCK_EC: Record<string, MockEcTransaction[]> = {
  '602': [
    { doc_no: 'KLG-1-02211-2017-18', registered_on: '2017-09-14', nature: 'Sale Deed', nature_kn: 'ಕ್ರಯ ಪತ್ರ', status: 'COMPLETED' },
    { doc_no: 'KLG-1-00873-2021-22', registered_on: '2022-03-12', nature: 'Simple Mortgage (Canara Bank)', nature_kn: 'ಅಡಮಾನ ಪತ್ರ', status: 'ACTIVE' },
  ],
};

export function mockEcFor(survey: string): MockEcTransaction[] {
  return (
    MOCK_EC[survey] ?? [
      { doc_no: `KLG-1-0${survey}-2012-13`, registered_on: '2012-06-02', nature: 'Partition Deed', nature_kn: 'ವಿಭಾಗ ಪತ್ರ', status: 'COMPLETED' },
    ]
  );
}

/** Guidance value (ಮಾರ್ಗಸೂಚಿ ದರ) for the mock village, ₹ per acre. */
export const MOCK_GUIDANCE_VALUE_INR_PER_ACRE = 950000;
