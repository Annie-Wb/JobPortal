import type {
  EmploymentType,
  RelevanceVerdict,
  WorkMode,
} from './types';

const TYPE_WEIGHTS: Record<EmploymentType, number> = {
  summer: 12,
  internship: 12,
  part_time: 10,
  thesis: 10,
  trainee: 6,
  full_time: 0,
  other: 0,
  unknown: 0,
};

const LOCATION_WEIGHTS: Record<string, number> = {
  lund: 10,
  malmo: 6,
  helsingborg: 3,
  eslov: 3,
  landskrona: 3,
  copenhagen: 2,
  remote: 2,
};

interface RoleSignal {
  label: string;
  pattern: RegExp;
  titlePoints: number;
  bodyPoints: number;
}

const ROLE_SIGNALS: RoleSignal[] = [
  {
    label: 'software',
    pattern: /\bsoftware\b|\bmjukvaru|\bprogramvaru|\butvecklare\b|\bdeveloper\b/i,
    titlePoints: 8,
    bodyPoints: 4,
  },
  {
    label: 'embedded',
    pattern: /\bembedded\b|\binbyggda\b|\binbyggd\b/i,
    titlePoints: 8,
    bodyPoints: 4,
  },
  { label: 'firmware', pattern: /\bfirmware\b/i, titlePoints: 8, bodyPoints: 4 },
  {
    label: 'fullstack',
    pattern: /\bfull[- ]?stack\b/i,
    titlePoints: 7,
    bodyPoints: 3,
  },
  { label: 'backend', pattern: /\bback[- ]?end\b/i, titlePoints: 7, bodyPoints: 3 },
  { label: 'frontend', pattern: /\bfront[- ]?end\b/i, titlePoints: 7, bodyPoints: 3 },
  {
    label: 'data',
    pattern: /\bdata\b|\bdataingenj|\bdata scientist\b/i,
    titlePoints: 6,
    bodyPoints: 3,
  },
  {
    label: 'ml-ai',
    pattern: /\bmachine learning\b|\bmaskininl(?:a|ä)rning\b|\bai\b|\bml\b|\bllm\b/i,
    titlePoints: 6,
    bodyPoints: 3,
  },
  {
    label: 'devops-cloud',
    pattern: /\bdevops\b|\bcloud\b|\bmlops\b|\bplatform engineer\b/i,
    titlePoints: 6,
    bodyPoints: 3,
  },
  {
    label: 'security',
    pattern: /\bsecurity\b|\bcyber|\bs(?:a|ä)kerhet\b|\bpentest\b/i,
    titlePoints: 6,
    bodyPoints: 3,
  },
  {
    label: 'test-verification',
    pattern: /\btest\b|\bverification\b|\bverifiering\b|\btestning\b/i,
    titlePoints: 5,
    bodyPoints: 2,
  },
  {
    label: 'fpga-asic',
    pattern: /\bfpga\b|\basic\b|\bverilog\b|\bvhdl\b/i,
    titlePoints: 8,
    bodyPoints: 4,
  },
  {
    label: 'electronics',
    pattern: /\belectronics\b|\belektronik\b|\bhardware engineer\b/i,
    titlePoints: 5,
    bodyPoints: 2,
  },
  {
    label: 'signal-processing',
    pattern: /\bsignal processing\b|\bsignalbehandling\b/i,
    titlePoints: 6,
    bodyPoints: 3,
  },
  {
    label: 'robotics',
    pattern: /\brobotics\b|\brobot\b/i,
    titlePoints: 6,
    bodyPoints: 3,
  },
  {
    label: 'computer-vision',
    pattern: /\bcomputer vision\b|\bdatorseende\b/i,
    titlePoints: 6,
    bodyPoints: 3,
  },
  {
    label: 'networking',
    pattern: /\bnetworking\b|\bn(?:a|ä)tverk\b|\btelecom\b/i,
    titlePoints: 5,
    bodyPoints: 2,
  },
];

const SENIOR_PATTERN =
  /\b(senior|principal|staff|lead|manager|director|head of|chef|projektledare)\b/i;
const NON_TECH_PATTERN =
  /\b(sales|marketing|hr|human resources|finance|accounting|admin|administration|recruit|talent acquisition|communications?|business analyst|audit|auditor|product owner|art|audio|sound design|game designer|level designer|nurse|warehouse|logistics|retail|cook|cleaner|driver)\b|sjuksk|undersk|v(?:a|å)rd|omsorg|lager|logistik|butik|kock|restaurang|st(?:a|ä)d|chauff(?:o|ö)r|containerloss|bibliotek|library|barnvakt|nanny|pedagog|f(?:o|ö)rskola|skola|l(?:a|ä)rare/i;
const NON_CS_ENGINEERING_PATTERN =
  /\b(mechanical|civil|construction|manufacturing|process engineer|chemical|hvac|facilities)\b/i;

export interface RelevanceInput {
  title: string;
  description: string;
  keywords: string[];
  locationKey: string | null;
  employmentType: EmploymentType;
  workMode: WorkMode | null;
}

/**
 * Score a normalized job. The row is always stored; this only decides whether
 * it appears in the default feed and whether it can notify.
 */
export function classify(input: RelevanceInput): RelevanceVerdict {
  const title = input.title;
  const body = `${input.title}\n${input.description}\n${input.keywords.join(' ')}`;
  const reasons: string[] = [];
  let score = 0;

  const typePoints = TYPE_WEIGHTS[input.employmentType];
  if (typePoints !== 0) {
    score += typePoints;
    reasons.push(`type:${input.employmentType} (+${typePoints})`);
  }

  let hasTitleRole = false;
  for (const signal of ROLE_SIGNALS) {
    if (signal.pattern.test(title)) {
      hasTitleRole = true;
      score += signal.titlePoints;
      reasons.push(`title:${signal.label} (+${signal.titlePoints})`);
    } else if (signal.pattern.test(body)) {
      score += signal.bodyPoints;
      reasons.push(`body:${signal.label} (+${signal.bodyPoints})`);
    }
  }

  if (input.locationKey) {
    const points = LOCATION_WEIGHTS[input.locationKey] ?? 0;
    if (points !== 0) {
      score += points;
      reasons.push(`location:${input.locationKey} (+${points})`);
    }
  }

  if (SENIOR_PATTERN.test(title)) {
    score -= 30;
    reasons.push('title:senior (-30)');
  }
  if (NON_TECH_PATTERN.test(title)) {
    score -= 25;
    reasons.push('title:non-technical (-25)');
  } else if (NON_CS_ENGINEERING_PATTERN.test(title)) {
    score -= 15;
    reasons.push('title:non-cs-engineering (-15)');
  }

  // Generic descriptions mention "software", "security" and "data" everywhere.
  // A non-student job with no technical role in the title is not a CS opening.
  if (!hasTitleRole && typePoints === 0) {
    score = Math.min(score, 0);
    reasons.push('title:no-technical-role (cap 0)');
  }

  // Remote-only roles outside the local market are still useful to students,
  // but only when the role itself is technical (the role signals above).
  return {
    isRelevant: score >= 8,
    score,
    reasons,
    employmentType: input.employmentType,
    locationKey: input.locationKey,
    workMode: input.workMode,
  };
}
