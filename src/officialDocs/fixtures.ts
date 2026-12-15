import { currentRtcYear } from './parse.js';

/**
 * DEV fixture content for Path A testing: an i-RTC, an i-MR extract and a Kaveri EC for mock survey
 * 483/2 (Kollegal). Every value can be overridden to produce the rejection cases.
 */
export interface FixtureLocation {
  district: string;
  taluk: string;
  hobli: string;
  village: string;
  survey: string;
  hissa: string | null;
}

export const KOLLEGAL_483_2: FixtureLocation = {
  district: 'Chamarajanagar',
  taluk: 'Kollegal',
  hobli: 'Kasaba',
  village: 'Kollegal',
  survey: '483',
  hissa: '2',
};

const locLines = (l: FixtureLocation) => [
  `District: ${l.district}`,
  `Taluk: ${l.taluk}`,
  `Hobli: ${l.hobli}`,
  `Village: ${l.village}`,
  `Survey No: ${l.survey}`,
  ...(l.hissa ? [`Hissa No: ${l.hissa}`] : []),
];

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const yearsAgo = (now: Date, years: number) => new Date(Date.UTC(now.getUTCFullYear() - years, now.getUTCMonth(), now.getUTCDate()));

export function rtcFixture(now: Date, o: Partial<FixtureLocation> & { year?: string; col9?: string; khatedar?: string; extent?: string } = {}) {
  const l = { ...KOLLEGAL_483_2, ...o };
  return {
    title: 'Government of Karnataka - Bhoomi i-RTC (Pahani)',
    lines: [
      'Document: i-RTC (Pahani)',
      `Year: ${o.year ?? currentRtcYear(now)}`,
      ...locLines(l),
      `Extent (A-G): ${o.extent ?? '1-39'}`,
      'Land Class: AGRICULTURAL',
      `Khatedar: ${o.khatedar ?? 'Manjunatha bin Siddappa'} | Khata 212 | ${o.extent ?? '1-39'}`,
      'Survey Hissa Entries: 1, 2',
      `Col 9 Rights & Liabilities: ${o.col9 ?? 'No liabilities recorded'}`,
      'Col 11 Other Details: Dry land, crop: ragi',
    ],
  };
}

export function mutationRegisterFixture(now: Date, o: Partial<FixtureLocation> & { years?: number } = {}) {
  const l = { ...KOLLEGAL_483_2, ...o };
  return {
    title: 'Government of Karnataka - Bhoomi i-MR (Mutation Register Extract)',
    lines: [
      'Document: i-MR Mutation Register Extract',
      ...locLines(l),
      `Period: ${isoDay(yearsAgo(now, o.years ?? 16))} to ${isoDay(now)}`,
      'Mutation: MR 18/2011-12 | 2011-08-02 | Partition among family members',
      'Mutation: MR 07/2019-20 | 2019-06-14 | Inheritance (Pouti Khata)',
    ],
  };
}

export function ecFixture(now: Date, o: Partial<FixtureLocation> & { years?: number; form?: 15 | 16; endDaysAgo?: number; active?: boolean } = {}) {
  const l = { ...KOLLEGAL_483_2, ...o };
  const end = new Date(now.getTime() - (o.endDaysAgo ?? 3) * 86400000);
  const form = o.form ?? 15;
  return {
    title: `Kaveri 2.0 Encumbrance Certificate - Form ${form}`,
    lines: [
      `Document: Kaveri 2.0 Encumbrance Certificate Form ${form}${form === 16 ? ' (Nil Encumbrance)' : ''}`,
      ...locLines(l),
      `Period: ${isoDay(yearsAgo(end, o.years ?? 30))} to ${isoDay(end)}`,
      ...(form === 15
        ? [
            'Transaction: KLG-1-00412-2011-12 | 2011-08-02 | Partition Deed | COMPLETED',
            ...(o.active ? ['Transaction: KLG-1-00873-2021-22 | 2022-03-12 | Simple Mortgage (Canara Bank) | ACTIVE'] : []),
          ]
        : []),
    ],
  };
}
