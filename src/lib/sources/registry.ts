import type { SourceAdapter, SourceAdapterId, SourceConfig } from '../types';
import { jobtechAdapter } from './jobtech';
import { jsonldAdapter } from './jsonld';
import { rssAdapter } from './rss';
import { workdayAdapter } from './workday';

/**
 * Source registry. This is code, not env: an endpoint change is a reviewed
 * commit. Add a source with `enabled: false`, a fixture test and a live
 * `sources:check` run before flipping it on.
 */
export const SOURCE_REGISTRY: SourceConfig[] = [
  {
    id: 'arm',
    company: 'Arm',
    adapter: 'jsonld',
    listingUrl:
      'https://careers.arm.com/location/lund-skane-county-sweden-jobs/33099/2661886-3337385-2693678/4',
    homepageUrl: 'https://careers.arm.com/',
    enabled: true,
    intervalSeconds: 600,
    meta: { hrefPattern: '/job/lund/', maxDetails: 200 },
  },
  {
    id: 'ericsson',
    company: 'Ericsson',
    adapter: 'jsonld',
    listingUrl: 'https://jobs.ericsson.com/careers/sitemap.xml?domain=ericsson.com',
    homepageUrl: 'https://www.ericsson.com/en/careers',
    enabled: true,
    intervalSeconds: 600,
    meta: { sitemap: true, hrefPattern: 'lund', maxDetails: 200 },
  },
  {
    id: 'exjobb',
    company: 'Exjobb.com',
    adapter: 'jsonld',
    listingUrl: 'https://exjobb.com/ort/lund',
    homepageUrl: 'https://exjobb.com/',
    enabled: true,
    tier: 'secondary',
    intervalSeconds: 600,
    meta: { hrefPattern: '/exjobb/(?!$)', maxDetails: 200 },
  },
  {
    id: 'jobtech',
    company: 'JobTech / Platsbanken',
    adapter: 'jobtech',
    listingUrl: 'https://jobsearch.api.jobtechdev.se/search',
    homepageUrl: 'https://arbetsformedlingen.se/platsbanken',
    enabled: true,
    intervalSeconds: 600,
    allowEmpty: true,
    tier: 'secondary',
    meta: {
      employers: ["Ericsson", "Arm", "E.ON", "Sinch", "Combain", "Tactel", "Parkster", "Frontit", "Capgemini", "Alstom", "Scania", "Saab", "Neo4j", "Schneider Electric", "Scanfil", "Combine Control Systems", "Rivian", "Sandberg", "Lime", "Novotek", "Bring", "Axiom", "Flex Power Modules", "AFRY", "Bosch", "Combitech", "Nordea", "Svenska Handelsbanken", "Handelsbanken", "Xenergic", "Netcompany", "Knightec", "Siemens Energy", "ABB", "Regin", "CGI", "ASSA ABLOY", "Zenseact", "Hitachi Energy", "Granitor Systems", "Academic Work", "StudentConsulting", "Adecco", "Randstad", "Manpower", "SJR", "Poolia", "Lunds universitet", "Lunds kommun", "Malmö kommun", "Region Skåne", "Malmö universitet", "Skånetrafiken", "Länsstyrelsen Skåne", "MAX IV"],
      municipalityIds: ['muSY_tsR_vDZ', 'oYPt_yRA_Smm', 'qj3q_oXH_MGR', 'gfCw_egj_1M4', 'Yt5s_Vf9_rds'],
      municipalityNames: [
        'Lund',
        'Malmö',
        'Helsingborg',
        'Eslöv',
        'Landskrona',
        'Lomma',
        'Staffanstorp',
        'Kävlinge',
        'Burlöv',
        'Svedala',
        'Vellinge',
        'Trelleborg',
      ],
    },
  },
  {
    id: 'axis',
    company: 'Axis Communications',
    adapter: 'workday',
    listingUrl:
      'https://axis.wd3.myworkdayjobs.com/wday/cxs/axis/External_Career_Site/jobs',
    homepageUrl: 'https://www.axis.com/careers',
    enabled: true,
    intervalSeconds: 300,
    meta: {
      host: 'axis.wd3.myworkdayjobs.com',
      tenant: 'axis',
      site: 'External_Career_Site',
      locationFacet: '899a51749f1801c0c487d75b6903a05c',
    },
  },
  {
    id: 'huawei',
    company: 'Huawei Sweden R&D',
    adapter: 'rss',
    listingUrl: 'https://huaweisweden.teamtailor.com/jobs.rss',
    homepageUrl: 'https://www.huawei.com/se/',
    enabled: true,
    intervalSeconds: 600,
    meta: { locationFilter: 'Lund' },
  },
  {
    id: 'advenica',
    company: 'Advenica',
    adapter: 'rss',
    listingUrl: 'https://advenica.teamtailor.com/jobs.rss',
    homepageUrl: 'https://www.advenica.com/career/',
    enabled: true,
    intervalSeconds: 600,
  },
  {
    id: 'tetrapak',
    company: 'Tetra Pak',
    adapter: 'rss',
    listingUrl: 'https://jobs.tetrapak.com/sitemap.xml',
    homepageUrl: 'https://www.tetrapak.com/careers',
    enabled: true,
    intervalSeconds: 600,
    meta: { locationFilter: 'Lund' },
  },
  {
    id: 'minc',
    company: 'Minc',
    adapter: 'rss',
    listingUrl: 'https://startupjobs.minc.se/jobs.rss',
    homepageUrl: 'https://www.minc.se/',
    enabled: false,
    intervalSeconds: 600,
    allowEmpty: true,
  },
  {
    id: 'alfalaval',
    company: 'Alfa Laval',
    adapter: 'workday',
    listingUrl:
      'https://alfalaval.wd3.myworkdayjobs.com/wday/cxs/alfalaval/Alfa_Laval_jobs/jobs',
    homepageUrl: 'https://www.alfalaval.com/career/',
    enabled: true,
    intervalSeconds: 600,
    meta: {
      host: 'alfalaval.wd3.myworkdayjobs.com',
      tenant: 'alfalaval',
      site: 'Alfa_Laval_jobs',
      locationFacet: 'c74f6a3522b40129f5c1c4b4ec028b0a',
    },
  },
];

const ADAPTERS: Partial<Record<SourceAdapterId, SourceAdapter>> = {
  workday: workdayAdapter,
  rss: rssAdapter,
  jobtech: jobtechAdapter,
  jsonld: jsonldAdapter,
};

export function getSource(id: string): SourceConfig {
  const source = SOURCE_REGISTRY.find((candidate) => candidate.id === id);
  if (!source) throw new Error(`unknown source: ${id}`);
  return source;
}

export function getAdapter(source: SourceConfig): SourceAdapter {
  const adapter = ADAPTERS[source.adapter];
  if (!adapter) throw new Error(`no adapter registered for ${source.adapter}`);
  return adapter;
}

export function listSources(): SourceConfig[] {
  return SOURCE_REGISTRY;
}
