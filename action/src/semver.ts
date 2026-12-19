/**
 * Small, dependency-free version comparison good enough for semver and
 * common PEP 440 / Cargo versions. Pre-releases sort before the release.
 */
function parse(v: string): { nums: number[]; pre: string } {
  const clean = v.trim().replace(/^[v=]+/, '').split('+')[0];
  const dash = clean.indexOf('-');
  const main = dash >= 0 ? clean.slice(0, dash) : clean;
  let pre = dash >= 0 ? clean.slice(dash + 1) : '';
  const nums: number[] = [];
  for (const part of main.split('.')) {
    const m = /^(\d+)(.*)$/.exec(part);
    if (!m) {
      pre ||= part;
      break;
    }
    nums.push(Number(m[1]));
    if (m[2]) {
      pre ||= m[2];
      break;
    }
  }
  return { nums, pre };
}

export function compareVersions(a: string, b: string): number {
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i++) {
    const x = pa.nums[i] ?? 0;
    const y = pb.nums[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}
